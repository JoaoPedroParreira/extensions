"""Consultas de presença pedidas pela galeria, sem acesso a ficheiros ou controlo de uploads."""
import json
import math
import re
import time
import uuid

SCHEMA = '''CREATE TABLE IF NOT EXISTS presence_checks(
    id TEXT PRIMARY KEY, expectation TEXT NOT NULL, state TEXT NOT NULL,
    result TEXT, created_at REAL NOT NULL, updated_at REAL NOT NULL);
    CREATE INDEX IF NOT EXISTS presence_pending ON presence_checks(state,created_at);'''


class PresenceChecks:
    """Usa a transação e o diário da ponte, mantendo estas consultas separadas das tarefas de envio."""
    def queue_presence_checks(self, candidates):
        """Só a app local cria pedidos; a extensão recebe IDs e valores esperados, nunca caminhos dos originais."""
        if not isinstance(candidates,list) or not 0 < len(candidates) <= 200:
            raise ValueError('A verificação precisa de 1 a 200 merges conhecidos.')
        expected=[]
        fields={'history_id','video_id','channel_id','privacy','duration_seconds'}
        for item in candidates:
            if (not isinstance(item,dict) or set(item)!=fields
                    or not re.fullmatch(r'[a-f0-9]{32}',str(item.get('history_id')))
                    or not re.fullmatch(r'[A-Za-z0-9_-]{11}',str(item.get('video_id')))
                    or not re.fullmatch(r'UC[A-Za-z0-9_-]{22}',str(item.get('channel_id')))
                    or item.get('privacy') not in {'unlisted','private','public'}
                    or type(item.get('duration_seconds')) not in (int,float)
                    or not math.isfinite(item['duration_seconds']) or not 0 < item['duration_seconds'] <= 43200):
                raise ValueError('Faltam ID, canal, duração ou privacidade deste merge.')
            expected.append(dict(item))
        now=time.time();requests=[]
        with self.connection(write=True) as db:
            for item in expected:
                identifier=uuid.uuid4().hex
                db.execute('INSERT INTO presence_checks VALUES(?,?,?,?,?,?)',
                    (identifier,json.dumps(item,sort_keys=True),'queued',None,now,now))
                self._event(db,None,'gallery_presence_requested',dict(item,check_id=identifier))
                requests.append(dict(item,id=identifier,state='queued',created_at=now))
        return requests

    def presence_checks(self, identifiers=None):
        """Expira pedidos sem resposta; uma extensão desligada nunca faz a app presumir que o vídeo está ausente."""
        if identifiers is not None and (not isinstance(identifiers,list) or len(identifiers)>200
                or any(not re.fullmatch(r'[a-f0-9]{32}',str(value)) for value in identifiers)):
            raise ValueError('Lista de consultas inválida.')
        now=time.time()
        with self.connection(write=True) as db:
            expired=db.execute("SELECT id FROM presence_checks WHERE state='queued' AND created_at<?",(now-180,)).fetchall()
            for row in expired:
                result={'state':'unknown','checked_at':now,'message':'Sem resposta atual da extensão. Vídeo por confirmar; não foi reenviado nem apagado.'}
                db.execute('UPDATE presence_checks SET state=?,result=?,updated_at=? WHERE id=?',('unknown',json.dumps(result),now,row['id']))
                self._event(db,None,'gallery_presence_result',dict(result,check_id=row['id']))
            if identifiers is None:
                rows=db.execute("SELECT * FROM presence_checks WHERE state='queued' ORDER BY created_at,id LIMIT 200").fetchall()
            elif identifiers:
                rows=db.execute('SELECT * FROM presence_checks WHERE id IN ('+','.join('?' for _ in identifiers)+')',identifiers).fetchall()
            else:rows=[]
            return [dict(json.loads(row['expectation']),id=row['id'],state=row['state'],created_at=row['created_at'],
                         result=json.loads(row['result']) if row['result'] else None) for row in rows]

    def presence_result(self, identifier, result):
        """Valida uma prova curta do mesmo ID em duas leituras; não cria recibos integrais nem autoriza limpeza."""
        if not isinstance(result,dict) or not re.fullmatch(r'[a-f0-9]{32}',str(identifier)):
            raise ValueError('Resultado de consulta inválido.')
        allowed={'state','video_id','channel_id','privacy','duration_seconds','phase','availability_label',
                 'cancel_available','observations','span_ms','message'}
        if set(result)-allowed or result.get('state') not in {'available','pending','review','unknown'}:
            raise ValueError('Resultado de presença contém campos não permitidos.')
        # Mensagens ficam locais; recusam-se dados inesperados e números não finitos antes de escrever.
        from .store import safe_text
        clean=dict(result)
        if 'message' in clean:clean['message']=safe_text(clean['message'],700)
        json.dumps(clean,sort_keys=True,allow_nan=False)
        now=time.time()
        with self.connection(write=True) as db:
            row=db.execute('SELECT * FROM presence_checks WHERE id=?',(identifier,)).fetchone()
            if row is None:raise ValueError('Esta consulta não foi pedida pela app.')
            expected=json.loads(row['expectation'])
            if clean.get('video_id')!=expected['video_id'] or clean.get('channel_id')!=expected['channel_id']:
                raise ValueError('O resultado não pertence ao vídeo e canal pedidos.')
            if row['state']!='queued':
                previous=json.loads(row['result']);previous.pop('checked_at',None)
                if previous==clean:return dict(json.loads(row['result']))
                raise ValueError('Esta consulta já terminou; pede uma nova verificação.')
            if now-row['created_at']>180:raise ValueError('Esta consulta expirou; pede uma nova verificação.')
            if clean['state']=='available':
                duration,span=clean.get('duration_seconds'),clean.get('span_ms')
                if (clean.get('privacy')!=expected['privacy'] or clean.get('phase')!='complete'
                        or clean.get('availability_label') not in {'uploaded','published'} or clean.get('cancel_available') is not False
                        or type(clean.get('observations')) is not int or clean['observations']<2
                        or type(duration) not in (int,float) or not math.isfinite(duration) or duration<=0 or abs(duration-expected['duration_seconds'])>2
                        or type(span) not in (int,float) or not math.isfinite(span) or not 1000<=span<=30000):
                    raise ValueError('A presença ainda não tem duas leituras estáveis com duração e privacidade corretas.')
            clean['checked_at']=now
            db.execute('UPDATE presence_checks SET state=?,result=?,updated_at=? WHERE id=?',
                       (clean['state'],json.dumps(clean,sort_keys=True,allow_nan=False),now,identifier))
            self._event(db,None,'gallery_presence_result',dict(clean,check_id=identifier,history_id=expected['history_id']))
            return clean
