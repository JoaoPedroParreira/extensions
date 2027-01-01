"""Testes locais da ponte; não abrem Chrome nem contactam o YouTube."""
import io
from contextlib import closing
import json
from pathlib import Path
import struct
import tempfile
import subprocess
import os
import sys
import unittest
from unittest.mock import patch
from chrome_studio_extension.bridge.store import Store, VERSION
from chrome_studio_extension.bridge.host import Host, read_message, write_message, extension_id, main

CHANNEL = 'UC' + 'a' * 22
VIDEO = 'abcdefghijk'


class BridgeTests(unittest.TestCase):
    def setUp(self):
        """Cada teste tem um vídeo sintético de 5 bytes e uma base local descartável."""
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1])))
        self.video = self.folder / 'vídeo.mp4'
        self.video.write_bytes(b'video')
        self.store = Store(self.folder / 'data')
        self.job = self.store.enqueue(self.video, CHANNEL, 'Teste', 'Descrição', duration=60)
        self.owner = 'a' * 32
        self.sequence = 0

    def event(self, kind, payload):
        """Simula ACKs duráveis com IDs de evento únicos, sem confundir o protocolo com a interface."""
        self.sequence += 1
        job=self.store.get(self.job['id'])
        payload=dict(control_revision=job['control_revision'],observation_epoch=job['observation_epoch'],**payload)
        return self.store.report(self.job['id'], self.owner, kind, payload, f'event-test-{self.sequence}')

    def start(self):
        """Reserva e confirma a tentativa antes de permitir enviar bytes."""
        self.store.claim(self.job['id'], self.owner, CHANNEL)
        self.event('attempt_started', {'channel_id': CHANNEL})

    def proof(self):
        """Constrói um recibo sintético completo; nenhum segredo ou URL privada é necessário."""
        return dict(source='chrome_debugger', video_id=VIDEO, channel_id=CHANNEL, file_size=5,
                    confirmed_bytes=5, session_hash='a' * 64, request_id='123.4', http_status=200, final_status='final')

    def test_duplicate_file_is_the_same_job(self):
        duplicate = self.store.enqueue(self.video, CHANNEL, 'Teste', 'Descrição', duration=60)
        self.assertEqual(duplicate['id'], self.job['id'])

    def test_same_file_in_another_row_is_refused_once_one_row_has_an_upload(self):
        """0.11.5: identidade do ficheiro (caminho+tamanho+mtime) ignora o canal: só um envio por ficheiro."""
        other_channel = 'UC' + 'b' * 22
        second = self.store.enqueue(self.video, other_channel, 'Teste', 'Descrição', duration=60)
        self.assertNotEqual(second['id'], self.job['id'])   # ainda nenhum envio registado: são duas linhas
        self.start()
        with self.assertRaisesRegex(ValueError, 'já tem um envio registado .*não começo outro'):
            self.store.claim(second['id'], self.owner, other_channel)
        self.assertEqual(self.store.get(second['id'])['state'], 'queued')
        third = self.store.enqueue(self.video, 'UC' + 'c' * 22, 'Teste', 'Descrição', duration=60)
        self.assertEqual(third['id'], self.job['id'])        # devolve a linha existente, sem inserir outra
        self.assertEqual(len(self.store.list_jobs()), 2)
        self.assertEqual(self.store.retarget_queued('UC' + 'd' * 22), [])  # nem passa a linha gémea para outro canal

    def test_selection_dispatched_never_becomes_confirm_selection_or_a_retry(self):
        self.start()
        self.event('selection_dispatched', {'file_size': 5, 'filename': 'vídeo.mp4', 'message': 'a entregar'})
        self.event('review_required', {'message': 'target_closed na Etapa 6'})
        job = self.store.get(self.job['id'])
        self.assertTrue(job['selection_dispatched'])
        self.assertEqual(job['recovery_action'], 'resume_preparation')
        with self.assertRaisesRegex(ValueError, 'não pode repetir a seleção'):
            self.store.authorize_selection_retry(self.job['id'])
        with self.assertRaisesRegex(ValueError, 'outro ficheiro'):
            self.event('selection_dispatched', {'file_size': 6, 'filename': 'vídeo.mp4'})

    def test_review_signature_is_normalized_fnv1a(self):
        from chrome_studio_extension.bridge.store import review_signature
        self.assertEqual(review_signature('', ''), 'cbf29ce484222325')  # base FNV-1a sem texto
        self.assertEqual(review_signature('A', ''), 'af63dc4c8601ec8c')  # FNV-1a de "a"
        self.assertEqual(review_signature('  Etapa   6 ', 'ERRO\n  Grave '), review_signature('etapa 6', 'erro grave'))
        self.assertEqual(len(review_signature('x' * 500, 'y' * 500)), 16)

    def test_draft_resume_circuit_blocks_only_automatic_after_three_same_reviews(self):
        """Mesmo erro 3×: automático recusado; manual ('app_resume') passa e mantém o contador."""
        fresh = self.store.get(self.job['id'])
        self.assertEqual(fresh['last_review_sig'], '');self.assertEqual(fresh['same_review_count'], 0)
        self.start()
        self.event('file_selected', {'file_size': 5, 'filename': 'vídeo.mp4'})
        self.event('video_observed', {'video_id': VIDEO, 'channel_id': CHANNEL})
        message = 'Botão Guardar em falta'
        self.event('review_required', {'message': message})
        job = self.store.get(self.job['id'])
        self.assertEqual(job['same_review_count'], 1);self.assertEqual(len(job['last_review_sig']), 16)
        first_sig = job['last_review_sig']
        for variant in (message, '  BOTÃO   guardar\nem falta  '):
            resumed = self.store.authorize_draft_resume(self.job['id'], 'automatic')
            self.assertTrue(resumed['draft_resume_authorized'])
            self.event('review_required', {'message': variant})
            job = self.store.get(self.job['id'])
            self.assertEqual(job['last_review_sig'], first_sig)
            self.assertFalse(job.get('draft_resume_authorized'))
        job = self.store.get(self.job['id'])
        self.assertEqual(job['same_review_count'], 3)
        with self.assertRaisesRegex(ValueError, 'com o mesmo erro'):
            self.store.authorize_draft_resume(self.job['id'], 'automatic')
        self.assertFalse(self.store.get(self.job['id']).get('draft_resume_authorized'))
        manual = self.store.authorize_draft_resume(self.job['id'], 'app_resume')
        self.assertTrue(manual['draft_resume_authorized'])
        self.assertEqual(manual['same_review_count'], 3)  # manual não apaga o contador
        self.event('review_required', {'message': message})
        self.assertEqual(self.store.get(self.job['id'])['same_review_count'], 4)
        with self.assertRaisesRegex(ValueError, 'com o mesmo erro'):
            self.store.authorize_draft_resume(self.job['id'], 'automatic')
        self.event('review_required', {'message': 'Outro erro diferente'})
        job = self.store.get(self.job['id'])
        self.assertEqual(job['same_review_count'], 1);self.assertNotEqual(job['last_review_sig'], first_sig)
        resumed = self.store.authorize_draft_resume(self.job['id'], 'automatic')
        self.assertTrue(resumed['draft_resume_authorized'])

    def test_environment_block_asks_to_fix_chrome_and_is_cleared_by_an_explicit_retry(self):
        self.start()
        self.event('review_required', {'message': 'Outra extensão', 'reason': 'environment_blocked'})
        job = self.store.get(self.job['id'])
        self.assertEqual(job['review_reason'], 'environment_blocked')
        self.assertEqual(job['recovery_action'], 'fix_environment')
        retried = self.store.authorize_selection_retry(self.job['id'])
        self.assertNotIn('review_reason', retried)
        self.assertEqual(retried['recovery_action'], None)
        self.store.claim(self.job['id'], self.owner, CHANNEL)
        self.event('attempt_started', {'channel_id': CHANNEL})
        self.event('review_required', {'message': 'Botão em falta', 'reason': 'interface_or_connection_requires_review'})
        self.assertEqual(self.store.get(self.job['id'])['recovery_action'], 'confirm_selection')

    def test_resume_after_a_healthy_observation_never_requeues_the_upload(self):
        self.start();self.event('video_observed',{'video_id':VIDEO,'channel_id':CHANNEL})
        self.event('settings_applied',{'privacy':'unlisted','title_matches':True,'description_matches':True})
        self.event('settings_saved',{'video_id':VIDEO,'channel_id':CHANNEL,'privacy':'unlisted','save_confirmed':True})
        self.event('observation_state',{'observation_state':'healthy','video_id':VIDEO,'channel_id':CHANNEL})
        job = self.store.set_auto_start(self.job['id'], True)
        self.assertEqual(job['state'], 'uploading');self.assertFalse(job['auto_start'])
        with self.assertRaises(ValueError):
            self.store.claim(self.job['id'], self.owner, CHANNEL)
        again = self.store.enqueue(self.video, CHANNEL, 'Teste', 'Descrição', duration=60, job_id=self.job['id'])
        self.assertEqual(again['id'], self.job['id']);self.assertEqual(again['attempt'], 1)

    def test_old_control_and_observation_callbacks_cannot_override_stop_or_new_reader(self):
        self.start()
        first=self.store.observer_claim(self.job['id'],self.owner,0)
        old={'control_revision':0,'observation_epoch':first['observation_epoch'],'percent':15}
        self.store.observer_claim(self.job['id'],self.owner,0)
        with self.assertRaisesRegex(ValueError,'observação antiga'):
            self.store.report(self.job['id'],self.owner,'upload_progress',old,'old-observer-test')
        with self.assertRaisesRegex(ValueError,'observação antiga'):
            self.store.report(self.job['id'],self.owner,'review_required',old,'old-error-test')
        self.store.set_auto_start(self.job['id'],False)
        with self.assertRaisesRegex(ValueError,'autorização antiga'):
            self.store.report(self.job['id'],self.owner,'review_required',old,'old-control-test')
        with self.assertRaises(ValueError):self.store.heartbeat(self.job['id'],self.owner,0,first['observation_epoch'])
        self.assertTrue(self.store.get(self.job['id'])['stop_requested'])
        self.assertEqual(self.store.get(self.job['id'])['attempt'],1)

    def test_healthy_observation_resolves_old_error_but_keeps_history(self):
        self.start();self.event('video_observed',{'video_id':VIDEO,'channel_id':CHANNEL})
        self.event('settings_applied',{'privacy':'unlisted','title_matches':True,'description_matches':True})
        self.event('settings_saved',{'video_id':VIDEO,'channel_id':CHANNEL,'privacy':'unlisted','save_confirmed':True})
        self.event('review_required',{'message':'target_closed'})
        self.event('observation_state',{'observation_state':'healthy','video_id':VIDEO,'channel_id':CHANNEL})
        job=self.store.get(self.job['id'])
        self.assertEqual(job['state'],'uploading');self.assertEqual(job['observation_state'],'healthy')
        self.assertNotIn('review_message',job);self.assertGreater(job['last_observed_at'],0)
        self.assertTrue(any(event['kind']=='review_required' for event in self.store.events(job['id'])))

    def test_old_extension_can_read_but_cannot_claim_an_upload(self):
        host=Host(self.store)
        info=host.handle({'id':'hello-old','command':'hello','args':{'protocol':1,'client_id':self.owner,'client_version':'0.6.0'}})
        self.assertFalse(info['write_compatible'])
        self.assertEqual(host.handle({'id':'get-old','command':'get_job','args':{'job_id':self.job['id']}})['job']['attempt'],0)
        with self.assertRaisesRegex(ValueError,'Recarrega'):
            host.handle({'id':'claim-old','command':'claim','args':{'job_id':self.job['id'],'channel_id':CHANNEL}})

    def test_outdated_extension_or_low_memory_cannot_claim_an_upload(self):
        from chrome_studio_extension.bridge.host import upload_start_blocker
        host=Host(self.store)
        host.handle({'id':'hello-v','command':'hello','args':{'protocol':1,'client_id':self.owner,'client_version':VERSION,'extension_version':'0.0.1'}})
        with self.assertRaisesRegex(ValueError,'a app traz a'):
            host.handle({'id':'claim-v','command':'claim','args':{'job_id':self.job['id'],'channel_id':CHANNEL}})
        self.assertEqual(self.store.get(self.job['id'])['state'],'queued')
        gb=1024**3
        self.assertRegex(upload_start_blocker('0.11.3','0.11.3',(int(1.3*gb),int(31.2*gb))),'Pouca memória: 1.3 GB disponíveis de 31.2 GB')
        self.assertIsNone(upload_start_blocker('0.11.3','0.11.3',(int(2.5*gb),int(31.2*gb))))
        self.assertIsNone(upload_start_blocker('0.11.3','0.11.3',(int(0.7*gb),4*gb)))  # 4 GB de RAM: basta 0,6 GB
        self.assertIsNone(upload_start_blocker('0.12.0','0.11.3',(None,None)))

    def test_no_second_attempt_or_other_owner(self):
        self.start()
        with self.assertRaises(ValueError):
            self.store.claim(self.job['id'], 'b' * 32, CHANNEL)
        with self.assertRaises(ValueError):
            self.event('attempt_started', {})

    def test_app_stop_revokes_queued_upload_and_resume_keeps_same_id(self):
        """Uma tarefa em espera não pode começar depois de Parar na app."""
        paused = self.store.set_auto_start(self.job['id'], False)
        self.assertTrue(paused['stop_requested'])
        self.assertFalse(paused['auto_start'])
        with self.assertRaises(ValueError):
            self.store.claim(self.job['id'], self.owner, CHANNEL)
        resumed = self.store.set_auto_start(self.job['id'], True)
        self.assertEqual(resumed['id'], self.job['id'])
        self.assertFalse(resumed['stop_requested'])
        self.store.claim(resumed['id'], self.owner, CHANNEL)

    def test_stop_after_claim_blocks_file_selection_attempt(self):
        """Mesmo uma reserva já obtida não autoriza selecionar o ficheiro após Parar."""
        self.store.claim(self.job['id'], self.owner, CHANNEL)
        self.store.set_auto_start(self.job['id'], False)
        with self.assertRaises(ValueError):
            self.event('attempt_started', {'channel_id': CHANNEL})
        self.assertEqual(self.store.get(self.job['id'])['attempt'], 0)
        self.store.set_auto_start(self.job['id'], True)
        self.store.claim(self.job['id'], self.owner, CHANNEL)
        self.event('attempt_started', {'channel_id': CHANNEL})
        self.assertEqual(self.store.get(self.job['id'])['attempt'], 1)

    def test_wrong_channel_and_changed_file_are_blocked(self):
        with self.assertRaises(ValueError):
            self.store.claim(self.job['id'], self.owner, 'UC' + 'b' * 22)
        self.video.write_bytes(b'changed')
        with self.assertRaises(ValueError):
            self.store.claim(self.job['id'], self.owner, CHANNEL)

    def test_resume_unblocks_existing_attempt_but_never_requeues_it(self):
        """Parar/Retomar não deve deixar stop_requested preso nem criar uma seleção nova."""
        self.start()
        self.store.set_auto_start(self.job['id'],False)
        resumed=self.store.set_auto_start(self.job['id'],True)
        self.assertFalse(resumed['stop_requested']);self.assertFalse(resumed['auto_start'])
        self.assertEqual(resumed['attempt'],1);self.assertNotEqual(resumed['state'],'queued')

    def test_selected_file_can_resume_only_its_same_video_metadata(self):
        """Uma suspensão após a seleção permite recuperar só o ID/canal/ficheiro confirmados."""
        self.start()
        with self.assertRaises(ValueError):
            self.event('preparation_resumed',dict(video_id=VIDEO,channel_id=CHANNEL))
        self.event('file_selected',dict(filename=self.video.name,file_size=5))
        self.event('video_observed',dict(video_id=VIDEO,channel_id=CHANNEL))
        self.event('review_required',dict(message='Suspensão durante Detalhes'))
        with self.assertRaises(ValueError):
            self.event('preparation_resumed',dict(video_id='zyxwvutsrqp',channel_id=CHANNEL))
        resumed=self.event('preparation_resumed',dict(video_id=VIDEO,channel_id=CHANNEL))
        self.assertEqual(resumed['state'],'preparing');self.assertEqual(resumed['attempt'],1)
        with self.assertRaises(ValueError):
            self.store.authorize_selection_retry(self.job['id'])

    def test_explicit_selection_retry_preserves_the_previous_attempt_and_is_used_once(self):
        """Uma tentativa sem prova não volta à fila por acaso; só o botão explícito pode fazê-lo."""
        self.start();self.event('review_required',dict(message='Seletor não confirmou'))
        retry=self.store.authorize_selection_retry(self.job['id'])
        self.assertEqual(retry['attempt'],1);self.assertTrue(retry['selection_retry_authorized'])
        self.store.claim(self.job['id'],self.owner,CHANNEL)
        started=self.event('attempt_started',dict(channel_id=CHANNEL))
        self.assertEqual(started['attempt'],2);self.assertFalse(started.get('selection_retry_authorized'))
        with self.assertRaises(ValueError):
            self.event('attempt_started',dict(channel_id=CHANNEL))

    def test_retry_accepts_transfer_stage_before_attempt_started(self):
        """Nova seleção autorizada (attempt=1): as Etapas 3/4 chegam antes do attempt_started e são aceites."""
        self.start();self.event('review_required',dict(message='Seletor não confirmou'))
        self.store.authorize_selection_retry(self.job['id'],'automatic')
        self.store.claim(self.job['id'],self.owner,CHANNEL)
        staged=self.event('transfer_stage',dict(stage='Etapa 3'))
        self.assertEqual((staged['state'],staged['attempt']),('claimed',1))
        self.event('transfer_stage',dict(stage='Etapa 4'))
        # Escolher/entregar o ficheiro continua a exigir a tentativa iniciada.
        with self.assertRaises(ValueError):
            self.event('selection_dispatched',dict(filename=self.video.name,file_size=5))
        with self.assertRaises(ValueError):
            self.event('file_selected',dict(filename=self.video.name,file_size=5))
        self.assertEqual(self.event('attempt_started',dict(channel_id=CHANNEL))['attempt'],2)

    def test_app_resume_during_a_retry_preparation_preserves_the_existing_claim(self):
        """Retomar na app não invalida a reserva da extensão entre Criar e escolher o ficheiro."""
        self.start();self.event('review_required',dict(message='Menu indisponível'))
        self.store.authorize_selection_retry(self.job['id'])
        self.store.claim(self.job['id'],self.owner,CHANNEL)
        resumed=self.store.set_auto_start(self.job['id'],True)
        self.assertEqual(resumed['state'],'claimed')
        self.assertEqual(self.event('attempt_started',dict(channel_id=CHANNEL))['attempt'],2)

    def test_review_action_distinguishes_selection_confirmation_from_an_existing_upload(self):
        """O botão principal deve saber se pode observar, retomar metadados ou pedir outra seleção."""
        self.start();self.event('review_required',dict(message='Seleção não confirmada'))
        self.assertEqual(self.store.get(self.job['id'])['recovery_action'],'confirm_selection')
        self.store.authorize_selection_retry(self.job['id'])
        self.store.claim(self.job['id'],self.owner,CHANNEL)
        self.event('review_required',dict(message='Menu falhou antes da seleção'))
        self.assertEqual(self.store.get(self.job['id'])['recovery_action'],'retry_ready')

    def test_fresh_pre_selection_review_can_retry_before_any_attempt(self):
        """Uma falha antes de escolher o ficheiro (tentativa 0) pede confirmação e pode voltar à fila."""
        self.store.claim(self.job['id'], self.owner, CHANNEL)
        job = self.event('review_required', {'message': 'O separador de envio não abriu'})
        self.assertEqual((job['state'], job['attempt'], job['recovery_action']), ('review', 0, 'confirm_selection'))
        retry = self.store.authorize_selection_retry(self.job['id'])
        self.assertEqual((retry['state'], retry['attempt']), ('queued', 0))
        self.assertTrue(retry['selection_retry_authorized'])
        self.store.claim(self.job['id'], self.owner, CHANNEL)
        started = self.event('attempt_started', {'channel_id': CHANNEL})
        self.assertEqual((started['state'], started['attempt']), ('preparing', 1))

    def test_automatic_selection_retry_stops_after_three_identical_reviews(self):
        """O mesmo erro 3× trava a repetição automática; a ação explícita continua a poder tentar."""
        self.store.claim(self.job['id'], self.owner, CHANNEL)
        for _ in range(3):
            self.event('review_required', {'message': 'O separador de envio não abriu'})
        job = self.store.get(self.job['id'])
        self.assertEqual((job['same_review_count'], job['attempt']), (3, 0))
        with self.assertRaisesRegex(ValueError, 'Tentativas automáticas paradas'):
            self.store.authorize_selection_retry(self.job['id'], 'automatic')
        self.assertEqual(self.store.get(self.job['id'])['state'], 'review')
        explicit = self.store.authorize_selection_retry(self.job['id'])
        self.assertTrue(explicit['selection_retry_authorized'])
        self.assertEqual(explicit['same_review_count'], 3)  # manual não apaga o contador
        self.store.claim(self.job['id'], self.owner, CHANNEL)
        self.event('attempt_started', {'channel_id': CHANNEL})
        self.event('review_required', {'message': 'Outro erro diferente'})
        automatic = self.store.authorize_selection_retry(self.job['id'], 'automatic')
        self.assertEqual(automatic['state'], 'queued')
        latest = self.store.events(self.job['id'])[0]
        self.assertEqual((latest['kind'], latest['data']['reason']),
                         ('selection_retry_authorized', 'automatic_after_preparation_failure'))

    def test_transfer_stage_is_accepted_before_an_attempt_but_selection_is_not(self):
        """As etapas de preparação não implicam ficheiro escolhido; escolhê-lo continua a exigir tentativa."""
        self.store.claim(self.job['id'], self.owner, CHANNEL)
        job = self.event('transfer_stage', {'stage': 'Etapa 3/4 – Preparar o Studio'})
        self.assertEqual((job['state'], job['attempt']), ('claimed', 0))
        self.assertEqual(self.store.get(self.job['id'])['stage_label'], 'Etapa 3/4 – Preparar o Studio')
        with self.assertRaisesRegex(ValueError, 'tentativa autorizada'):
            self.event('file_selected', {'file_size': 5, 'filename': self.video.name})
        self.assertNotIn('file_selected', self.store.get(self.job['id']))

    def test_runtime_sleep_request_excludes_review_and_paused_jobs(self):
        """A ponte não prende a energia por ter um histórico ou um erro por rever."""
        self.assertFalse(self.store.runtime_active());self.start();self.assertTrue(self.store.runtime_active())
        self.store.set_auto_start(self.job['id'],False);self.assertFalse(self.store.runtime_active())
        self.event('review_required',dict(message='Parado'));self.assertFalse(self.store.runtime_active())

    def test_workspace_request_does_not_enqueue_or_restart_a_video(self):
        """Abrir/mostrar o grupo é independente da autorização para fazer uploads."""
        request=self.store.request_workspace()
        self.assertFalse(request['foreground'])
        self.assertEqual(self.store.workspace_request()['id'],request['id'])
        self.assertEqual(self.store.get(self.job['id'])['attempt'],0)
        self.assertFalse(self.store.get(self.job['id'])['auto_start'])
        self.assertIsNone(self.store.workspace_request(request['id']))

    def test_old_workspace_ack_preserves_a_more_recent_foreground_request(self):
        """Uma resposta atrasada ao arranque não apaga um clique posterior em Abrir Studio."""
        old=self.store.request_workspace()
        current=self.store.request_workspace(foreground=True)
        self.assertEqual(self.store.workspace_request(old['id']),current)
        self.assertIsNone(self.store.workspace_request(current['id']))

    def test_visual_hundred_percent_does_not_confirm_delivery(self):
        self.start()
        job = self.event('upload_progress', {'percent': 100})
        self.assertEqual(job['state'], 'uploading')
        self.assertFalse(job['has_receipt'])
        with self.assertRaises(ValueError):
            self.event('processing_verified', dict(video_id=VIDEO, channel_id=CHANNEL, privacy='unlisted', processing_complete=True, duration_seconds=60))

    def test_server_progress_is_visible_without_becoming_a_receipt(self):
        """A app recebe progresso real sem confundir bytes parciais ou 100% com entrega final."""
        self.start()
        result=self.event('upload_progress', {'percent':40,'received_bytes':2,'total_bytes':5})
        self.assertEqual(result['percent'],40)
        self.assertEqual(result['received_bytes'],2)
        self.assertFalse(result['has_receipt'])
        with self.assertRaises(ValueError):
            self.event('upload_progress', {'percent':50,'received_bytes':3,'total_bytes':6})

    def prepare_ui_delivery(self):
        """Guarda a preparação, ID, progresso e resposta a Guardar, pela ordem do Chrome."""
        self.start()
        self.event('settings_applied',dict(privacy='unlisted',title_matches=True,description_matches=True))
        self.event('video_observed',dict(video_id=VIDEO,channel_id=CHANNEL))
        self.event('upload_progress',dict(percent=100,phase='uploading',video_id=VIDEO,channel_id=CHANNEL,eta_seconds=0))
        self.event('settings_saved',dict(video_id=VIDEO,channel_id=CHANNEL,privacy='unlisted',save_confirmed=True))
        return dict(source='studio_ui_transition',video_id=VIDEO,channel_id=CHANNEL,file_size=5,
                    previous_percent=100,phase='processing_queued',cancel_available=False,observations=2)

    def test_ui_transition_advances_but_does_not_invent_bytes_or_allow_cleanup(self):
        """O fim mostrado nas prints liberta a fila sem substituir a prova integral necessária para apagar."""
        proof=self.prepare_ui_delivery()
        result=self.event('ui_delivery_confirmed',{'ui_receipt':proof})
        self.assertEqual(result['state'],'received')
        self.assertFalse(result['has_receipt'])
        self.assertNotIn('received_bytes',result)
        self.assertEqual(Store(self.folder/'data').get(self.job['id'])['ui_receipt'],proof)
        self.assertEqual(self.event('processing_pending',{})['state'],'processing')
        with self.assertRaises(ValueError):
            self.event('processing_verified',dict(video_id=VIDEO,channel_id=CHANNEL,privacy='unlisted',processing_complete=True,duration_seconds=60))
        self.assertTrue(self.video.exists())

    def test_ui_transition_without_save_releases_queue_but_never_verifies(self):
        """0.15.38: Guardar falhado não prende a fila depois de o YouTube começar a processar,
        mas sem Guardar o ecrã nunca dá o vídeo como verificado (a limpeza continua presa)."""
        self.start()
        self.event('settings_applied',dict(privacy='unlisted',title_matches=True,description_matches=True))
        self.event('video_observed',dict(video_id=VIDEO,channel_id=CHANNEL))
        self.event('upload_progress',dict(percent=99,phase='uploading',video_id=VIDEO,channel_id=CHANNEL,eta_seconds=0))
        proof=dict(source='studio_ui_transition',video_id=VIDEO,channel_id=CHANNEL,file_size=5,
                   previous_percent=99,phase='processing_queued',cancel_available=False,observations=2)
        self.assertEqual(self.event('ui_delivery_confirmed',{'ui_receipt':proof})['state'],'received')
        with self.assertRaises(ValueError):
            self.event('processing_verified',dict(video_id=VIDEO,channel_id=CHANNEL,privacy='unlisted',processing_complete=True,
                                                  duration_seconds=60,proof='studio_ui',confirmations=2))
        self.assertTrue(self.video.exists())

    def test_failed_save_after_processing_is_seen_releases_queue_without_cleanup(self):
        """0.15.38 (lote a926f65c): o mesmo ID visto a carregar e depois duas vezes a processar;
        o Guardar falha (review_required) mas a entrega fica aceite e o vídeo nunca é dado como verificado."""
        self.start()
        self.event('settings_applied',dict(privacy='unlisted',title_matches=True,description_matches=True))
        self.event('video_observed',dict(video_id=VIDEO,channel_id=CHANNEL))
        self.event('upload_progress',dict(percent=99,phase='uploading',video_id=VIDEO,channel_id=CHANNEL,eta_seconds=0))
        healthy=dict(observation_state='healthy',video_id=VIDEO,channel_id=CHANNEL,phase='processing',row_matched=True,cancel_available=False)
        self.event('observation_state',healthy)
        # Uma só leitura a processar ainda não chega.
        self.assertEqual(self.event('review_required',{'message':'Guardar falhou'})['state'],'review')
        self.event('observation_state',healthy)
        job=self.event('review_required',{'message':'Guardar falhou outra vez'})
        self.assertEqual(job['state'],'received')
        self.assertEqual(job['ui_receipt']['source'],'studio_ui_observed')
        self.assertTrue(job['save_pending'])
        with self.assertRaises(ValueError):
            self.event('processing_verified',dict(video_id=VIDEO,channel_id=CHANNEL,privacy='unlisted',processing_complete=True,
                                                  duration_seconds=60,proof='studio_ui',confirmations=2))
        self.assertTrue(self.video.exists())

    def failed_save_received(self):
        """0.15.42: chega a received/save_pending pelo caminho real do lote a926f65c (Guardar falhado)."""
        self.start()
        self.event('settings_applied',dict(privacy='unlisted',title_matches=True,description_matches=True))
        self.event('file_selected',dict(filename=self.job['filename'],file_size=5))
        self.event('video_observed',dict(video_id=VIDEO,channel_id=CHANNEL))
        self.event('upload_progress',dict(percent=99,phase='uploading',video_id=VIDEO,channel_id=CHANNEL,eta_seconds=0))
        healthy=dict(observation_state='healthy',video_id=VIDEO,channel_id=CHANNEL,phase='processing',row_matched=True,cancel_available=False)
        self.event('observation_state',healthy);self.event('observation_state',healthy)
        job=self.event('review_required',{'message':'Guardar falhou'})
        self.assertEqual((job['state'],job['save_pending']),('received',True))
        return job

    def test_processing_count_needs_matched_row_without_cancel_and_resets_on_upload_reading(self):
        """0.15.42: leituras sem row_matched (ou com Cancelar) não contam; uma leitura «a enviar» pelo meio repõe a zero."""
        self.start()
        self.event('video_observed',dict(video_id=VIDEO,channel_id=CHANNEL))
        self.event('upload_progress',dict(percent=99,phase='uploading',video_id=VIDEO,channel_id=CHANNEL,eta_seconds=0))
        base=dict(observation_state='healthy',video_id=VIDEO,channel_id=CHANNEL,phase='processing')
        good=dict(base,row_matched=True,cancel_available=False)
        for reading in (base,dict(base,row_matched=False,cancel_available=False),dict(base,row_matched=True,cancel_available=True)):
            self.assertEqual(self.event('observation_state',reading)['processing_seen'],0)
        with self.assertRaises(ValueError):
            self.event('observation_state',dict(good,row_matched='sim'))
        self.assertEqual(self.event('observation_state',good)['processing_seen'],1)
        self.assertEqual(self.event('observation_state',dict(good,phase='uploading'))['processing_seen'],0)
        self.event('observation_state',good)
        self.assertEqual(self.event('review_required',{'message':'Guardar falhou'})['state'],'review')
        self.event('observation_state',good)
        self.assertEqual(self.event('review_required',{'message':'Guardar falhou'})['state'],'received')

    def test_save_pending_draft_is_finished_and_returns_to_received_then_verifies(self):
        """0.15.42: a confirmação pede para acabar o MESMO rascunho; o Guardar confirmado devolve a tarefa a received."""
        self.failed_save_received()
        job=self.store.authorize_draft_resume(self.job['id'],'automatic')
        self.assertEqual(job['state'],'review')
        self.assertTrue(job['draft_resume_authorized'])
        self.assertEqual(job['ui_receipt']['source'],'studio_ui_observed')
        self.store.observer_claim(self.job['id'],self.owner,job['control_revision'])
        self.assertEqual(self.event('preparation_resumed',dict(video_id=VIDEO,channel_id=CHANNEL))['state'],'preparing')
        self.event('settings_applied',dict(privacy='unlisted',title_matches=True,description_matches=True))
        job=self.event('settings_saved',dict(video_id=VIDEO,channel_id=CHANNEL,privacy='unlisted',save_confirmed=True))
        self.assertEqual(job['state'],'received')
        self.assertNotIn('save_pending',job)
        # A observação seguinte da extensão não faz a tarefa voltar atrás.
        self.assertEqual(self.event('upload_progress',dict(percent=100,phase='processing',video_id=VIDEO,channel_id=CHANNEL))['state'],'received')
        job=self.event('processing_verified',dict(video_id=VIDEO,channel_id=CHANNEL,privacy='unlisted',processing_complete=True,
                                                  duration_seconds=60,proof='studio_ui',confirmations=2))
        self.assertEqual(job['state'],'verified')

    def test_settings_saved_is_accepted_in_received_while_save_is_pending(self):
        """0.15.42: o Guardar que chega com a tarefa já em received (save_pending) é aceite sem a fazer recuar."""
        self.failed_save_received()
        job=self.event('settings_saved',dict(video_id=VIDEO,channel_id=CHANNEL,privacy='unlisted',save_confirmed=True))
        self.assertEqual(job['state'],'received')
        self.assertTrue(job['settings_saved'])
        with self.assertRaises(ValueError):
            self.store.authorize_draft_resume(self.job['id'],'automatic')

    def test_expired_owner_lets_another_connection_bring_processing_proof_only_after_delivery(self):
        """0.15.42 (lotes 33e297da, 3f3d1383): reserva expirada em received/processing deixa de recusar a prova para sempre."""
        proof=self.prepare_ui_delivery()
        self.event('ui_delivery_confirmed',{'ui_receipt':proof})
        other='b'*32
        with self.assertRaises(ValueError):
            self.store.report(self.job['id'],other,'processing_pending',{},'event-other-1')
        with self.store.connection(write=True) as db:
            db.execute('UPDATE jobs SET lease_until=? WHERE id=?',(1.0,self.job['id']))
        bad=dict(video_id=VIDEO,channel_id=CHANNEL,privacy='private',processing_complete=True,duration_seconds=60,proof='studio_ui',confirmations=2)
        with self.assertRaises(ValueError):
            self.store.report(self.job['id'],other,'processing_verified',bad,'event-other-2')
        self.assertEqual(self.store.report(self.job['id'],other,'processing_pending',{},'event-other-3')['state'],'processing')
        with self.store.connection() as db:
            self.assertEqual(db.execute('SELECT lease_owner FROM jobs WHERE id=?',(self.job['id'],)).fetchone()[0],other)
        with self.assertRaises(ValueError):  # o antigo dono já não é dono
            self.store.report(self.job['id'],self.owner,'processing_pending',{},'event-other-4')

    def test_expired_owner_before_delivery_is_still_refused(self):
        """Sem entrega registada (preparing/uploading/review) a reserva expirada nunca muda de dono."""
        self.start()
        with self.store.connection(write=True) as db:
            db.execute('UPDATE jobs SET lease_until=? WHERE id=?',(1.0,self.job['id']))
        with self.assertRaises(ValueError):
            self.store.report(self.job['id'],'b'*32,'processing_pending',{},'event-other-5')

    def test_app_verified_closes_the_bridge_task_only_with_the_same_proof(self):
        """0.15.42: a app confirmou pela API e retirou o lote: a tarefa fica verified e a extensão deixa de a pedir."""
        proof=self.prepare_ui_delivery()
        self.event('ui_delivery_confirmed',{'ui_receipt':proof})
        api=dict(video_id=VIDEO,file_size=5,privacy='unlisted',checked_at=1.0,upload_status='processed',processing_status='succeeded')
        for changes in ({'privacy':'private'},{'file_size':4},{'video_id':'zyxwvutsrqp'},{'upload_status':'uploaded'}):
            with self.subTest(changes=changes),self.assertRaises(ValueError):
                self.store.app_verified(self.job['id'],{**api,**changes})
        job=self.store.app_verified(self.job['id'],api)
        self.assertEqual(job['state'],'verified')
        self.assertEqual(self.store.app_verified(self.job['id'],api)['state'],'verified')
        self.assertTrue(self.video.exists())

    def test_failed_save_while_still_uploading_stays_in_review(self):
        """Sem leitura a processar, um Guardar falhado continua em revisão (o envio pode estar a decorrer)."""
        self.start()
        self.event('video_observed',dict(video_id=VIDEO,channel_id=CHANNEL))
        self.event('upload_progress',dict(percent=40,phase='uploading',video_id=VIDEO,channel_id=CHANNEL,eta_seconds=60))
        self.event('observation_state',dict(observation_state='healthy',video_id=VIDEO,channel_id=CHANNEL,phase='uploading'))
        self.assertEqual(self.event('review_required',{'message':'Guardar falhou'})['state'],'review')

    def test_two_studio_readings_after_ui_delivery_verify_and_allow_cleanup(self):
        """0.11.7: sem recibo de rede, duas leituras de «processamento concluído» na página contam como verificação."""
        proof=self.prepare_ui_delivery()
        self.event('ui_delivery_confirmed',{'ui_receipt':proof})
        base=dict(video_id=VIDEO,channel_id=CHANNEL,privacy='unlisted',processing_complete=True,duration_seconds=60,proof='studio_ui')
        for changes in ({'confirmations':1},{'privacy':'private'},{'duration_seconds':30},{'video_id':'zyxwvutsrqp'},{'proof':'outro'},{'confirmations':'2'}):
            with self.subTest(changes=changes),self.assertRaises(ValueError):
                self.event('processing_verified',{**base,'confirmations':2,**changes})
        job=self.event('processing_verified',dict(base,confirmations=2))
        self.assertEqual(job['state'],'verified')
        self.assertEqual(job['receipt']['source'] if isinstance(job['receipt'],dict) else json.loads(job['receipt'])['source'],'studio_ui_verified')

    def test_manual_link_marks_received_and_never_requeues_or_resends(self):
        """0.15.15: «Colar link…» — o vídeo já está no YouTube; a tarefa passa a received e nunca volta à fila."""
        self.start()
        self.event('review_required', {'message': 'target_closed'})
        self.assertEqual(self.store.get(self.job['id'])['recovery_action'], 'confirm_selection')
        with self.assertRaisesRegex(ValueError, 'outro canal'):
            self.store.manual_link(self.job['id'], VIDEO, 'UC' + 'b' * 22)
        with self.assertRaisesRegex(ValueError, 'inválido'):
            self.store.manual_link(self.job['id'], 'curto')
        self.assertEqual(self.store.get(self.job['id'])['state'], 'review')  # recusas não mudam nada
        job = self.store.manual_link(self.job['id'], VIDEO, CHANNEL, origin='pasted_link', verified_match=True)
        self.assertEqual((job['state'], job['video_id'], job['ui_receipt']['source']), ('received', VIDEO, 'manual'))
        self.assertIsNone(job['recovery_action'])
        self.assertFalse(job['auto_start'])
        # Nenhuma retoma automática: nem seleção nova, nem retomar, nem reserva.
        with self.assertRaisesRegex(ValueError, 'não pode repetir a seleção'):
            self.store.authorize_selection_retry(self.job['id'])
        self.assertEqual(self.store.set_auto_start(self.job['id'], True)['state'], 'received')
        with self.assertRaises(ValueError):
            self.store.claim(self.job['id'], self.owner, CHANNEL)
        self.assertEqual(self.store.get(self.job['id'])['state'], 'received')
        self.assertIn('manual_link', [event['kind'] for event in self.store.events(self.job['id'])])
        # A extensão (outra ligação, sem dono) pode trazer a prova de processamento do MESMO vídeo.
        base = dict(video_id=VIDEO, channel_id=CHANNEL, privacy='unlisted', processing_complete=True, duration_seconds=60,
                    proof='studio_ui', confirmations=2)
        with self.assertRaises(ValueError):
            self.store.report(self.job['id'], 'b' * 32, 'processing_verified', dict(base, duration_seconds=30), 'manual-verify-0')
        with self.assertRaises(ValueError):
            self.store.report(self.job['id'], 'b' * 32, 'upload_progress', {'percent': 5}, 'manual-verify-1')
        verified = self.store.report(self.job['id'], 'b' * 32, 'processing_verified', base, 'manual-verify-2')
        self.assertEqual(verified['state'], 'verified')
        self.assertEqual(self.store.manual_link(self.job['id'], VIDEO)['state'], 'verified')  # repetir é inofensivo
        with self.assertRaisesRegex(ValueError, 'outro vídeo'):
            self.store.manual_link(self.job['id'], 'zyxwvutsrqp')

    def test_manual_link_replaces_an_old_id_and_drops_its_receipt(self):
        self.start()
        self.event('upload_received', {'receipt': self.proof()})
        job = self.store.manual_link(self.job['id'], 'zyxwvutsrqp', CHANNEL)
        self.assertEqual((job['video_id'], job['has_receipt'], job['previous_video_ids']), ('zyxwvutsrqp', False, [VIDEO]))
        self.assertEqual(job['previous_receipt']['video_id'], VIDEO)

    def test_manual_link_is_refused_while_the_extension_holds_the_job(self):
        self.start()
        with self.assertRaisesRegex(ValueError, 'a trabalhar'):
            self.store.manual_link(self.job['id'], VIDEO, CHANNEL)
        self.assertEqual(self.store.get(self.job['id'])['state'], 'preparing')

    def test_studio_readings_without_ui_delivery_never_verify(self):
        """Sem a entrega vista no Studio, as leituras da página não chegam."""
        self.prepare_ui_delivery()
        with self.assertRaises(ValueError):
            self.event('processing_verified',dict(video_id=VIDEO,channel_id=CHANNEL,privacy='unlisted',processing_complete=True,
                                                  duration_seconds=60,proof='studio_ui',confirmations=5))

    def available_proof(self,with_percent=True):
        """O mesmo ficheiro já pode estar carregado depois de uma pausa, sem observar o processamento ao vivo."""
        self.start()
        self.event('file_selected',{'filename':self.video.name,'file_size':5})
        self.event('video_observed',{'video_id':VIDEO,'channel_id':CHANNEL})
        self.event('settings_applied',{'privacy':'unlisted','title_matches':True,'description_matches':True})
        if with_percent:self.event('upload_progress',{'percent':79,'phase':'uploading','video_id':VIDEO,'channel_id':CHANNEL})
        self.event('settings_saved',{'video_id':VIDEO,'channel_id':CHANNEL,'privacy':'unlisted','save_confirmed':True})
        return {'source':'studio_ui_available','video_id':VIDEO,'channel_id':CHANNEL,'file_size':5,
                'previous_percent':79 if with_percent else None,'phase':'complete','cancel_available':False,'observations':2,
                'privacy':'unlisted','duration_seconds':60,'availability_label':'uploaded','span_ms':1500}

    def test_already_available_same_id_releases_queue_without_inventing_a_byte_receipt(self):
        proof=self.available_proof()
        job=self.event('ui_delivery_confirmed',{'ui_receipt':proof})
        self.assertEqual(job['state'],'received');self.assertEqual(job['percent'],100)
        self.assertFalse(job['has_receipt']);self.assertIsNone(job['receipt'])
        self.assertNotIn('received_bytes',job)
        with self.assertRaises(ValueError):
            self.event('processing_verified',{'video_id':VIDEO,'channel_id':CHANNEL,'privacy':'unlisted','processing_complete':True,'duration_seconds':60})
        self.assertTrue(self.video.exists())

    def test_instant_upload_can_resume_and_reconcile_without_an_old_percentage(self):
        proof=self.available_proof(with_percent=False)
        self.event('review_required',{'message':'O browser reiniciou'})
        self.assertEqual(self.store.get(self.job['id'])['recovery_action'],'observe_existing')
        self.event('observation_resumed',{'video_id':VIDEO,'channel_id':CHANNEL})
        self.assertEqual(self.event('ui_delivery_confirmed',{'ui_receipt':proof})['state'],'received')

    def test_available_receipt_rejects_wrong_context_incomplete_duration_or_unstable_read(self):
        proof=self.available_proof()
        for changes in ({'video_id':'zyxwvutsrqp'},{'privacy':'private'},{'duration_seconds':30},{'cancel_available':True},
                        {'availability_label':'pending'},{'span_ms':0},{'span_ms':40000},{'span_ms':float('nan')},{'observations':1}):
            with self.subTest(changes=changes),self.assertRaises(ValueError):
                self.event('ui_delivery_confirmed',{'ui_receipt':dict(proof,**changes)})
        self.assertEqual(self.store.get(self.job['id'])['state'],'uploading')

    def test_unknown_phase_does_not_falsely_refresh_the_old_progress_timestamp(self):
        self.available_proof();old=self.store.get(self.job['id'])['last_progress_at']
        job=self.event('observation_state',{'observation_state':'recovering','phase':'unknown','video_id':VIDEO,'channel_id':CHANNEL})
        self.assertEqual(job['observed_phase'],'unknown');self.assertEqual(job['percent'],79)
        self.assertEqual(job['last_progress_at'],old)

    def test_wrong_id_cancel_button_or_unstable_transition_cannot_release_queue(self):
        """Nem o título repetido nem os 100% com Cancelar satisfazem a passagem para processamento."""
        proof=self.prepare_ui_delivery()
        for changes in ({'video_id':'zyxwvutsrqp'},{'cancel_available':True},{'observations':1},{'phase':'uploading'},{'file_size':4}):
            with self.subTest(changes=changes),self.assertRaises(ValueError):
                self.event('ui_delivery_confirmed',{'ui_receipt':dict(proof,**changes)})
        self.assertEqual(self.store.get(self.job['id'])['state'],'uploading')

    def test_save_click_or_existing_processing_row_without_upload_is_insufficient(self):
        """As opções precisam de resposta confirmada e o envio do ID tem de ter sido observado."""
        self.start()
        with self.assertRaises(ValueError):
            self.event('settings_saved',dict(video_id=VIDEO,channel_id=CHANNEL,privacy='unlisted',save_confirmed=True))
        self.assertFalse(self.store.get(self.job['id']).get('settings_saved',False))

    def test_changed_merge_after_ui_observation_is_kept_for_review(self):
        """A interface não autoriza avançar um lote cuja cópia foi substituída durante a operação."""
        proof=self.prepare_ui_delivery()
        self.video.write_bytes(b'changed')
        with self.assertRaises(ValueError):
            self.event('ui_delivery_confirmed',{'ui_receipt':proof})

    def test_recovery_only_resumes_observation_of_a_saved_id_not_the_upload_attempt(self):
        """A lease expirada deixa observar de novo o vídeo certo, mantendo a tentativa em 1."""
        self.prepare_ui_delivery()
        with self.store.connection(write=True) as db:
            db.execute('UPDATE jobs SET lease_until=1 WHERE id=?',(self.job['id'],))
        self.assertEqual(self.store.list_jobs()[0]['state'],'uploading')
        self.assertEqual(self.store.get(self.job['id'])['observation_state'],'recovering')
        resumed=self.event('observation_resumed',dict(video_id=VIDEO,channel_id=CHANNEL))
        self.assertEqual(resumed['state'],'uploading')
        self.assertEqual(resumed['attempt'],1)
        self.store.set_auto_start(self.job['id'],False)
        with self.assertRaises(ValueError):
            self.event('observation_resumed',dict(video_id=VIDEO,channel_id=CHANNEL))

    def test_observed_channel_is_saved_without_cookies_or_login(self):
        """O canal chega pela ligação local; não é pedido email, token ou acesso ao perfil Chrome."""
        host=Host(self.store)
        host.handle({'id':'hello','command':'hello','args':{'protocol':1,'client_id':self.owner,'client_version':VERSION}})
        host.handle({'id':'channel','command':'browser_observed','args':{'channel_id':CHANNEL,'channel_name':'Conta teste'}})
        self.assertEqual(self.store.browser_state()['channel_id'],CHANNEL)
        self.assertEqual(self.store.browser_state()['channel_name'],'Conta teste')
        with self.assertRaises(ValueError):
            self.store.browser_state('not-a-channel','Wrong')

    def test_strong_receipt_and_matching_processing_complete(self):
        self.start()
        job = self.event('upload_received', {'receipt': self.proof()})
        self.assertEqual(job['state'], 'received')
        job = self.event('processing_verified', dict(video_id=VIDEO, channel_id=CHANNEL, privacy='unlisted', processing_complete=True, duration_seconds=60))
        self.assertEqual(job['state'], 'verified')
        report = json.loads(Path(self.store.export(job['id'])).read_text(encoding='utf-8'))
        self.assertEqual(report['job']['receipt']['confirmed_bytes'], 5)
        self.assertTrue(self.video.exists())

    def test_wrong_size_never_becomes_received(self):
        self.start()
        proof = self.proof()
        proof['confirmed_bytes'] = 4
        with self.assertRaises(ValueError):
            self.event('upload_received', {'receipt': proof})
        self.assertFalse(self.store.get(self.job['id'])['has_receipt'])

    def test_lease_expiry_and_late_outbox_receipt(self):
        self.start()
        with self.store.connection(write=True) as db:
            db.execute('UPDATE jobs SET lease_until=1 WHERE id=?', (self.job['id'],))
        self.assertEqual(self.store.list_jobs()[0]['state'], 'review')
        self.event('upload_progress', {'percent': 100})
        self.event('video_observed', {'video_id': VIDEO, 'channel_id': CHANNEL})
        self.assertEqual(self.event('upload_received', {'receipt': self.proof()})['state'], 'received')

    def test_replayed_event_is_deduplicated_after_lost_ack(self):
        self.start()
        payload = {'percent': 25}
        self.store.report(self.job['id'], self.owner, 'upload_progress', payload, 'stable-event-id')
        Store(self.folder / 'data').report(self.job['id'], self.owner, 'upload_progress', payload, 'stable-event-id')
        self.assertEqual(sum(event['event_id'] == 'stable-event-id' for event in self.store.events()), 1)
        with self.assertRaises(ValueError):
            self.store.report(self.job['id'], self.owner, 'upload_progress', {'percent': 30}, 'stable-event-id')

    def test_host_has_no_shell_delete_or_enqueue_command(self):
        host = Host(self.store)
        host.handle({'id': 'hello-test', 'command': 'hello', 'args': {'protocol': 1, 'client_id': self.owner,'client_version':VERSION}})
        for command in ('delete', 'exec', 'enqueue', 'merge'):
            with self.subTest(command=command), self.assertRaises(ValueError):
                host.handle({'id': 'command-test', 'command': command, 'args': {}})

    def test_limits_validate_before_queueing(self):
        for duration, size in ((43201, None), (0, None), (60, 0.000000001)):
            with self.subTest(duration=duration, size=size), self.assertRaises(ValueError):
                self.store.enqueue(self.video, CHANNEL, 'Teste', '', duration=duration, max_gb=size)

    def test_framing_unicode_and_partial_frames(self):
        stream = io.BytesIO()
        write_message(stream, {'text': 'ação'})
        stream.seek(0)
        self.assertEqual(read_message(stream), {'text': 'ação'})
        for data in (b'\x01', struct.pack('<I', 20) + b'{}'):
            with self.assertRaises((EOFError, ValueError)):
                read_message(io.BytesIO(data))
        self.assertEqual(len(extension_id()), 32)
        self.assertEqual(main(['chrome-extension://wrong/'], io.BytesIO(), io.BytesIO()), 2)

    def test_real_native_host_process_only_writes_framed_json(self):
        """Exercita o executável real por pipes binários, sem registar a ponte nem abrir Chrome."""
        source = io.BytesIO()
        write_message(source, {'id': 'hello', 'command': 'hello', 'args': {'protocol': 1, 'client_id': self.owner,'client_version':VERSION}})
        write_message(source, {'id': 'list', 'command': 'list_jobs', 'args': {}})
        write_message(source, {'id': 'refused', 'command': 'report', 'args': {'job_id': self.job['id'], 'kind': 'attempt_started', 'event_id': 'rejected-event-test', 'payload': {}}})
        host_path = Path(__file__).resolve().parents[1] / 'bridge' / 'host.py'
        result = subprocess.run([sys.executable, '-u', str(host_path), 'chrome-extension://' + extension_id() + '/'],
            input=source.getvalue(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=10,
            env=dict(os.environ, VIDEO_STUDIO_BRIDGE_DATA=str(self.folder / 'data'), PYTHONDONTWRITEBYTECODE='1'))
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
        replies = io.BytesIO(result.stdout)
        self.assertEqual(read_message(replies)['result']['protocol'], 1)
        listed = read_message(replies)['result']['jobs'][0]
        self.assertEqual(listed['id'], self.job['id'])
        self.assertNotIn('description', listed)
        self.assertNotIn('filepath', listed)
        refusal = read_message(replies)
        self.assertFalse(refusal['ok'])
        self.assertFalse(refusal['retryable'])
        self.assertTrue(any(item['kind']=='event_rejected' for item in self.store.events(self.job['id'])))
        self.assertIsNone(read_message(replies))


class BridgeRepairTests(unittest.TestCase):
    """Regressões 0.15.x: base ocupada, linhas corrompidas, IDs em falta e reservas expiradas."""
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1])))
        self.store = Store(self.folder / 'data')
        self.owner = 'a' * 32

    def video(self, name='v.mp4', size=5):
        path = self.folder / name
        path.write_bytes(b'z' * size)
        return path

    def report(self, job_id, kind, payload, n=1):
        job = self.store.get(job_id)
        payload = dict(control_revision=job['control_revision'], observation_epoch=job['observation_epoch'], **payload)
        return self.store.report(job_id, self.owner, kind, payload, f'evt-{kind}-{n}')

    def test_one_corrupt_row_is_skipped_recorded_and_never_requeued(self):
        import sqlite3
        healthy = self.store.enqueue(str(self.video('a.mp4')), CHANNEL, 'A', '', duration=10)
        broken = self.store.enqueue(str(self.video('b.mp4')), CHANNEL, 'B', '', duration=10)
        with closing(sqlite3.connect(self.store.database)) as db, db:
            db.execute("UPDATE jobs SET data='{\"id\":' WHERE id=?", (broken['id'],))
        self.assertEqual([job['id'] for job in self.store.list_jobs()], [healthy['id']])
        self.assertEqual(self.store.get(healthy['id'])['id'], healthy['id'])
        self.assertEqual([job['id'] for job in self.store.history_snapshot()['jobs']], [healthy['id']])
        with self.assertRaisesRegex(ValueError, 'corrompidos'):
            self.store.get(broken['id'])
        # Enfileirar outra vez o mesmo ficheiro/lote recusa em vez de criar um envio duplicado.
        with self.assertRaisesRegex(ValueError, 'corrompidos'):
            self.store.enqueue(str(self.folder / 'b.mp4'), CHANNEL, 'B', '', duration=10)
        self.store.list_jobs()
        events = [e for e in self.store.events(broken['id']) if e['kind'] == 'corrupt_job_quarantined']
        self.assertEqual(len(events), 1)  # registado uma só vez
        self.assertIn('Reparado automaticamente', events[0]['data']['message'])
        with closing(sqlite3.connect(self.store.database)) as db, db:  # a linha fica intacta para reparação manual
            self.assertEqual(db.execute('SELECT data FROM jobs WHERE id=?', (broken['id'],)).fetchone()[0], '{"id":')

    def test_reads_do_not_wait_for_a_writer_and_writes_retry_until_the_lock_is_released(self):
        import sqlite3, threading, time
        job = self.store.enqueue(str(self.video()), CHANNEL, 'A', '', duration=10)
        hold = sqlite3.connect(self.store.database, isolation_level=None, check_same_thread=False)
        hold.execute('BEGIN IMMEDIATE')
        try:
            started = time.monotonic()
            self.assertEqual(self.store.list_jobs()[0]['id'], job['id'])  # leitura simples em WAL
            self.assertLess(time.monotonic() - started, 2)
            threading.Timer(1.0, lambda: hold.execute('ROLLBACK')).start()
            self.store.runtime_event('lock_test', {'ok': True})  # BEGIN IMMEDIATE repetido com recuo
        finally:
            if hold.in_transaction:
                hold.execute('ROLLBACK')
            hold.close()
        self.assertTrue(any(e['kind'] == 'lock_test' for e in self.store.events()))

    def test_lock_retry_gives_up_after_the_configured_total_wait(self):
        import sqlite3, time
        self.store.LOCK_WAIT_SECONDS = 1.0
        hold = sqlite3.connect(self.store.database, isolation_level=None)
        hold.execute('BEGIN IMMEDIATE')
        try:
            started = time.monotonic()
            with self.assertRaisesRegex(sqlite3.OperationalError, 'locked'):
                self.store.runtime_event('lock_test', {})
            self.assertLess(time.monotonic() - started, 4)
        finally:
            hold.execute('ROLLBACK')
            hold.close()

    def _saved_attempt(self):
        job = self.store.enqueue(str(self.video()), CHANNEL, 'A', '', duration=10, auto_start=True)
        self.store.claim(job['id'], self.owner, CHANNEL)
        self.report(job['id'], 'attempt_started', {})
        self.report(job['id'], 'settings_applied', {'privacy': 'unlisted', 'title_matches': True, 'description_matches': True})
        return job['id']

    def test_settings_saved_progress_and_ui_receipt_require_a_valid_video_id(self):
        job_id = self._saved_attempt()
        with self.assertRaisesRegex(ValueError, 'confirmação do Studio'):
            self.report(job_id, 'settings_saved', {'privacy': 'unlisted', 'save_confirmed': True})
        with self.assertRaisesRegex(ValueError, 'confirmação do Studio'):
            self.report(job_id, 'settings_saved', {'privacy': 'unlisted', 'save_confirmed': True, 'video_id': None}, 2)
        self.report(job_id, 'upload_progress', {'percent': 50, 'phase': 'uploading', 'channel_id': CHANNEL})
        self.assertFalse(self.store.get(job_id).get('ui_upload_seen', False))
        proof = {'source': 'studio_ui_transition', 'video_id': None, 'channel_id': CHANNEL, 'file_size': 5,
                 'previous_percent': 99, 'phase': 'processing', 'cancel_available': False, 'observations': 2}
        self.assertFalse(self.store.valid_ui_receipt(proof, dict(self.store.get(job_id), settings_saved=True, ui_upload_seen=True), None))
        with self.assertRaises(ValueError):
            self.report(job_id, 'ui_delivery_confirmed', {'ui_receipt': proof})
        self.assertIsNone(self.store.get(job_id)['video_id'])
        self.assertNotEqual(self.store.get(job_id)['state'], 'received')

    def test_expired_claim_without_any_attempt_returns_to_the_queue(self):
        import sqlite3
        job = self.store.enqueue(str(self.video()), CHANNEL, 'A', '', duration=10, auto_start=True)
        self.store.claim(job['id'], self.owner, CHANNEL)
        with closing(sqlite3.connect(self.store.database)) as db, db:
            db.execute('UPDATE jobs SET lease_until=1 WHERE id=?', (job['id'],))
        listed = next(x for x in self.store.list_jobs() if x['id'] == job['id'])
        self.assertEqual((listed['state'], listed['attempt']), ('queued', 0))
        self.assertTrue(any(e['kind'] == 'claim_expired_requeued' for e in self.store.events(job['id'])))
        self.assertEqual(self.store.claim(job['id'], self.owner, CHANNEL)['state'], 'claimed')

    def test_expired_attempt_still_requires_review(self):
        import sqlite3
        job = self.store.enqueue(str(self.video()), CHANNEL, 'A', '', duration=10, auto_start=True)
        self.store.claim(job['id'], self.owner, CHANNEL)
        self.report(job['id'], 'attempt_started', {})
        with closing(sqlite3.connect(self.store.database)) as db, db:
            db.execute('UPDATE jobs SET lease_until=1 WHERE id=?', (job['id'],))
        self.assertEqual(self.store.list_jobs()[0]['state'], 'review')

    def test_corrupt_meta_values_do_not_raise(self):
        import sqlite3
        with closing(sqlite3.connect(self.store.database)) as db, db:
            for key in ('browser', 'extension_heartbeat', 'workspace_request'):
                db.execute("INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)", (key, '{broken'))
        self.assertEqual(self.store.browser_state(), {})
        self.assertEqual(self.store.extension_heartbeat(), {})
        self.assertIsNone(self.store.workspace_request())
        with closing(sqlite3.connect(self.store.database)) as db, db:
            db.execute("UPDATE meta SET value='[1]' WHERE key='workspace_request'")
        self.assertIsNone(self.store.workspace_request())

    def test_empty_review_message_is_replaced_by_a_default_text(self):
        job = self.store.enqueue(str(self.video()), CHANNEL, 'A', '', duration=10, auto_start=True)
        self.store.claim(job['id'], self.owner, CHANNEL)
        self.report(job['id'], 'attempt_started', {})
        self.report(job['id'], 'review_required', {'message': ''})
        self.assertEqual(self.store.get(job['id'])['review_message'], 'A operação exige revisão.')


class BridgeForcedScenarioTests(unittest.TestCase):
    """0.11.7: cenários forçados (base apagada/danificada, pedidos malformados, ficheiro desaparecido)."""
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1])))
        self.video = self.folder / 'vídeo.mp4'
        self.video.write_bytes(b'video')
        self.store = Store(self.folder / 'data')
        self.job = self.store.enqueue(self.video, CHANNEL, 'Teste', 'Descrição', duration=60)
        self.owner = 'a' * 32
        self.host = Host(self.store)
        self.host.handle({'id': 'h', 'command': 'hello', 'args': {'protocol': 1, 'client_id': self.owner, 'client_version': VERSION}})
        self.sequence = 0

    def frames(self, *messages):
        from chrome_studio_extension.bridge.host import serve
        class Guard:
            def refresh(self):
                pass
        source = io.BytesIO(b''.join(struct.pack('<I', len(json.dumps(m).encode())) + json.dumps(m).encode() for m in messages))
        target = io.BytesIO()
        code = serve(self.host, source, target, Guard())
        target.seek(0)
        replies = []
        while (reply := read_message(target)) is not None:
            replies.append(reply)
        return code, replies

    def report(self, kind, payload):
        self.sequence += 1
        job = self.store.get(self.job['id'])
        payload = dict(control_revision=job['control_revision'], observation_epoch=job['observation_epoch'], **payload)
        return {'id': f'r{self.sequence}', 'command': 'report',
                'args': {'job_id': self.job['id'], 'kind': kind, 'payload': payload, 'event_id': f'event-forced-{self.sequence}'}}

    def test_missing_video_is_a_permanent_refusal_that_never_blocks_the_outbox(self):
        self.store.claim(self.job['id'], self.owner, CHANNEL)
        self.video.unlink()
        code, replies = self.frames(self.report('attempt_started', {}))
        self.assertEqual(code, 0)
        self.assertFalse(replies[0]['ok'])
        self.assertIs(replies[0]['retryable'], False)
        self.assertIn('já não está no caminho', replies[0]['error'])
        with self.assertRaisesRegex(ValueError, 'já não está'):
            Store(self.folder / 'other').check_file(self.store.get(self.job['id']))

    def test_identifier_arguments_must_be_text(self):
        for value in ({'a': 1}, [1], 5):
            code, replies = self.frames({'id': 'x', 'command': 'get_job', 'args': {'job_id': value}})
            self.assertEqual(code, 0)
            self.assertIs(replies[0]['retryable'], False)
            self.assertIn('tem de ser texto', replies[0]['error'])

    def test_an_oversized_answer_becomes_a_short_error_instead_of_closing_the_bridge(self):
        with patch('chrome_studio_extension.bridge.host.MAX_MESSAGE', 200):
            code, replies = self.frames({'id': 'x', 'command': 'list_jobs'}, {'id': 'y', 'command': 'workspace_request'})
        self.assertEqual(code, 0)
        self.assertEqual(len(replies), 2)
        self.assertIn('excede o limite', replies[0]['error'])

    def test_unexpected_exception_is_journaled_for_the_app(self):
        with patch.object(Store, 'list_jobs', side_effect=RuntimeError('boom')):
            code, replies = self.frames({'id': 'x', 'command': 'list_jobs'}, {'id': 'y', 'command': 'list_jobs'})
        self.assertEqual(code, 0)
        self.assertIn('Falha na gravação local', replies[0]['error'])
        errors = self.store.extension_errors()
        self.assertEqual(len(errors), 1)
        self.assertEqual(errors[0]['source'], 'ponte')
        self.assertEqual(errors[0]['count'], 2)
        self.assertIn('RuntimeError: boom', errors[0]['detail'])

    def test_deleted_database_is_not_silently_recreated_empty(self):
        os.remove(self.store.database)
        code, replies = self.frames({'id': 'x', 'command': 'list_jobs'})
        self.assertEqual(code, 0)
        self.assertIn('desapareceu', replies[0]['error'])
        self.assertTrue(replies[0]['retryable'])
        self.assertFalse(self.store.database.exists())

    def test_corrupt_database_answers_with_the_reason_instead_of_crashing(self):
        folder = self.folder / 'corrupt'
        folder.mkdir()
        (folder / 'studio_bridge.sqlite3').write_bytes(b'not sqlite' * 500)
        hello = json.dumps({'id': 'h', 'command': 'hello', 'args': {'protocol': 1, 'client_id': self.owner}}).encode()
        source = io.BytesIO((struct.pack('<I', len(hello)) + hello) * 2)
        target = io.BytesIO()
        with patch.dict(os.environ, {'VIDEO_STUDIO_BRIDGE_DATA': str(folder)}):
            code = main(['chrome-extension://' + extension_id() + '/'], source, target)
        self.assertEqual(code, 4)
        target.seek(0)
        replies = [read_message(target), read_message(target)]
        for reply in replies:
            self.assertFalse(reply['ok'])
            self.assertIs(reply['retryable'], False)
            self.assertIn('danificada', reply['error'])
        self.assertEqual((folder / 'studio_bridge.sqlite3').read_bytes()[:10], b'not sqlite')  # nunca é apagada nem trocada

    def test_extension_errors_are_stored_deduplicated_and_capped_for_the_app(self):
        reply = self.host.handle({'id': 'h2', 'command': 'hello', 'args': {'protocol': 1, 'client_id': self.owner, 'client_version': VERSION}})
        self.assertIn('error_journal', reply['capabilities'])
        entry = {'id': 'c' * 32, 'at': '2026-12-09T10:00:00.000Z', 'last_at': '2026-12-09T10:00:00.000Z', 'count': 1, 'level': 'error',
                 'flow': 'envio', 'step': 'Etapa 6/8 – Selecionar o ficheiro no Studio', 'job_id': self.job['id'],
                 'message': 'Falhou https://segredo.example/x', 'detail': 'TypeError: x', 'extension_version': '0.11.7', 'delivered': False}
        self.assertEqual(self.host.handle({'id': 'e1', 'command': 'extension_errors', 'args': {'errors': [entry]}}), {'accepted': 1})
        self.host.handle({'id': 'e2', 'command': 'extension_errors', 'args': {'errors': [dict(entry, count=4, last_at='2026-12-09T10:05:00.000Z')]}})
        stored = self.store.extension_errors()
        self.assertEqual(len(stored), 1)
        self.assertEqual(stored[0]['count'], 4)
        self.assertEqual(stored[0]['source'], 'extensão')
        self.assertNotIn('segredo', stored[0]['message'])
        self.assertNotIn('delivered', stored[0])
        events = [event for event in self.store.events(self.job['id']) if event['kind'] == 'extension_error']
        self.assertEqual(len(events), 1)
        for bad in (None, [{'id': 'x'}], [dict(entry, message='')], [entry] * 51):
            with self.assertRaises(ValueError):
                self.store.record_extension_errors(bad)
        many = [dict(entry, id=f'{i:032x}', job_id=None) for i in range(50)]
        for _ in range(5):
            many = [dict(item, id=f'{int(item["id"], 16) + 50:032x}') for item in many]
            self.store.record_extension_errors(many)
        self.assertEqual(len(self.store.extension_errors()), Store.ERROR_KEEP)

    def test_queued_jobs_never_change_channel_silently_and_claim_says_why(self):
        other = 'UC' + 'z' * 22
        self.host.handle({'id': 'b', 'command': 'browser_observed', 'args': {'channel_id': other}})
        self.assertEqual(self.store.get(self.job['id'])['channel_id'], CHANNEL)
        with self.assertRaisesRegex(ValueError, 'Canal diferente'):
            self.store.claim(self.job['id'], self.owner, other)
        import sqlite3
        second = self.folder / 'b.mp4'
        second.write_bytes(b'other')
        empty = self.store.enqueue(second, CHANNEL, 'B', 'D', duration=10)
        with closing(sqlite3.connect(self.store.database)) as db, db:
            row = db.execute('SELECT data FROM jobs WHERE id=?', (empty['id'],)).fetchone()
            data = json.loads(row[0])
            data['channel_id'] = ''
            db.execute('UPDATE jobs SET data=? WHERE id=?', (json.dumps(data), empty['id']))
        self.assertEqual(self.store.retarget_queued(other), [empty['id']])
        self.assertEqual(self.store.get(empty['id'])['channel_id'], other)

    def test_healthy_observation_in_review_with_a_receipt_goes_to_processing(self):
        self.store.claim(self.job['id'], self.owner, CHANNEL)
        for kind, payload in [('attempt_started', {}), ('video_observed', {'video_id': VIDEO, 'channel_id': CHANNEL}),
                              ('settings_applied', {'privacy': 'unlisted', 'title_matches': True, 'description_matches': True, 'channel_id': CHANNEL}),
                              ('settings_saved', {'video_id': VIDEO, 'privacy': 'unlisted', 'save_confirmed': True}),
                              ('upload_received', {'receipt': dict(source='chrome_debugger', video_id=VIDEO, channel_id=CHANNEL, file_size=5,
                                                                    confirmed_bytes=5, session_hash='a' * 64, request_id='1.2', http_status=200, final_status='final')}),
                              ('review_required', {'message': 'perdi a página'}),
                              ('observation_state', {'observation_state': 'healthy', 'video_id': VIDEO, 'channel_id': CHANNEL, 'phase': 'processing'})]:
            code, replies = self.frames(self.report(kind, payload))
            self.assertTrue(replies[0]['ok'], (kind, replies[0]))
        self.assertEqual(self.store.get(self.job['id'])['state'], 'processing')

    def test_a_corrupt_event_row_does_not_hide_the_others(self):
        import sqlite3
        with closing(sqlite3.connect(self.store.database)) as db, db:
            db.execute("UPDATE events SET data='{broken' WHERE job_id=?", (self.job['id'],))
        events = self.store.events(self.job['id'])
        self.assertTrue(events)
        self.assertIsNone(events[0]['data'])

    def test_heartbeat_of_the_extension_waits_at_most_two_seconds_for_a_locked_database(self):
        calls = []
        original = Store.connection
        def spy(store, write=False, lock_wait=None):
            calls.append(lock_wait)
            return original(store, write, lock_wait)
        with patch.object(Store, 'connection', spy):
            self.store.extension_heartbeat('0.11.7', VERSION)
        self.assertEqual(calls, [2.0])
