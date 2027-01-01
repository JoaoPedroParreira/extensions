"""Fila local e rasto durável do protótipo Chrome, sem dependências externas."""
import contextlib
import datetime
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import sqlite3
import time
import uuid
from .presence import PresenceChecks, SCHEMA as PRESENCE_SCHEMA

VERSION = "0.9.0"
CHANNEL = re.compile(r"^UC[A-Za-z0-9_-]{22}$")
VIDEO = re.compile(r"^[A-Za-z0-9_-]{11}$")
STATES = {"queued", "claimed", "preparing", "uploading", "received", "processing", "verified", "review", "cancelled"}
PROJECT = Path(__file__).resolve().parents[1]


def default_data_dir():
    """Pasta da fila partilhada. A app (base em Rust) escolhe-a e passa-a a todos os processos:
    motor, ponte Python e ponte Rust usam assim sempre a MESMA base de dados."""
    chosen = os.environ.get("VIDEO_STUDIO_BRIDGE_DATA")
    return Path(chosen) if chosen else PROJECT / "data"


def now_iso():
    """Guarda instantes UTC explícitos para não confundir o horário de verão nos relatórios."""
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds")


def safe_text(value, limit=1500):
    """Retira credenciais e endereços privados de mensagens antes de as guardar."""
    value = str(value)[:8000]
    value = re.sub(r"https?://[^\s<>]+", "[endereço omitido]", value)
    value = re.sub(r"(?i)(authorization|cookie|bearer|access_token|refresh_token|upload_id|session_token)\s*[:= ]\s*[^\s,;]+",
                   r"\1=[omitido]", value)
    return value[:limit]


def json_text(value):
    """Serializa apenas valores JSON finitos, sem aceitar NaN nos limites ou nas provas."""
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def is_locked(error):
    """Uma base ocupada por outro processo (app, ponte Rust, antivírus) é transitória, não um erro do lote."""
    text = str(error).lower()
    return isinstance(error, sqlite3.OperationalError) and ("locked" in text or "busy" in text)


def meta_json(raw, default):
    """Um valor de meta corrompido não pode impedir a app de abrir: devolve o valor por omissão."""
    try:
        value = json.loads(raw)
    except (TypeError, ValueError):
        return default
    return value if isinstance(value, type(default)) or default is None and isinstance(value, dict) else default


PROCESSING_PHASES = {'processing_queued', 'processing', 'processing_delayed', 'complete'}


def _int_or_zero(value):
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def observed_delivery(data, video_id):
    """O mesmo ID foi visto a carregar (ui_upload_seen) e depois, em leituras saudáveis, a processar.
    Antes da 0.15.38 a contagem não existia: vale então a última fase observada com 99%+ visto a carregar."""
    if not data.get('ui_upload_seen') or not VIDEO.fullmatch(str(video_id or '')) or data.get('observed_phase') not in PROCESSING_PHASES:
        return False
    return (_int_or_zero(data.get('processing_seen')) >= 2
            or ('processing_seen' not in data and bool(data.get('last_observed_at')) and _int_or_zero(data.get('ui_percent')) >= 99))


def observed_receipt(data):
    """0.15.42: entrega vista no Studio (carregamento → processamento) sem recibo de rede nem Guardar confirmado."""
    return (data.get('ui_receipt') or {}).get('source') == 'studio_ui_observed'


def save_pending(data):
    """0.15.42: o ficheiro chegou ao YouTube, mas o rascunho continua por guardar (Detalhes → Visibilidade → Guardar)."""
    return observed_receipt(data) and bool(data.get('save_pending')) and not data.get('settings_saved')


class MissingDatabase(sqlite3.OperationalError):
    """A base da fila desapareceu depois de aberta (não é recriada vazia sem a app saber)."""


class CorruptJob(ValueError):
    """Linha da fila com dados ilegíveis: é posta de parte (não apagada) e nunca é reenviada sozinha."""


def not_paused(data):
    """Migra a intenção antiga sem transformar uma perda de observação num pedido da pessoa para parar."""
    return not data.get('stop_requested',False)


UI_VERIFY_READINGS = 2  # leituras seguidas de «processamento concluído» no Studio que contam como verificação


def review_signature(stage_label, review_message):
    """FNV-1a 64-bit de «etapa + mensagem» normalizados (minúsculas, espaços simples, máx. 200 caracteres)."""
    text = re.sub(r"\s+", " ", f"{stage_label or ''} {review_message or ''}".lower()).strip()[:200]
    value = 0xCBF29CE484222325
    for byte in text.encode("utf-8"):
        value = ((value ^ byte) * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    return "%016x" % value


def _data_review_signature(data):
    return review_signature(data.get('stage_label') or '', data.get('review_message') or '')

class Store(PresenceChecks):
    """Mantém tarefas e eventos numa base exclusiva deste protótipo; não tem operações de apagar vídeos."""
    def __init__(self, data_dir=None):
        """Cria só a pasta de dados escolhida para a extensão e uma base SQLite com escrita durável."""
        self.folder = Path(data_dir or default_data_dir()).resolve()
        self.folder.mkdir(parents=True, exist_ok=True)
        self.database = self.folder / "studio_bridge.sqlite3"
        with self.connection() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY, data TEXT NOT NULL, state TEXT NOT NULL,
                    video_id TEXT, receipt TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    lease_owner TEXT, lease_until REAL NOT NULL DEFAULT 0, attempt INTEGER NOT NULL DEFAULT 0,
                    fingerprint TEXT NOT NULL UNIQUE
                );
                CREATE TABLE IF NOT EXISTS events (
                    seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
                    job_id TEXT, at TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS event_job ON events(job_id, seq);
                CREATE TABLE IF NOT EXISTS merges (
                    id TEXT PRIMARY KEY, sources_key TEXT NOT NULL, output_key TEXT NOT NULL,
                    state TEXT NOT NULL, complete INTEGER NOT NULL DEFAULT 0, video_id TEXT,
                    data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS merge_sources ON merges(sources_key, complete);
            """)
            db.executescript(PRESENCE_SCHEMA)
        self._ready = True

    # Tempo total a esperar por uma base ocupada antes de desistir (com recuos crescentes).
    LOCK_WAIT_SECONDS = 20.0

    @contextlib.contextmanager
    def connection(self, write=False, lock_wait=None):
        """Serializa alterações concorrentes e sincroniza transações antes de responder ao Chrome.

        "database is locked" ao abrir ou no BEGIN IMMEDIATE é repetido com recuo até ~20 s no total."""
        deadline = time.monotonic() + (self.LOCK_WAIT_SECONDS if lock_wait is None else lock_wait)
        delay = 0.05
        while True:
            remaining = max(0.05, deadline - time.monotonic())
            if getattr(self, '_ready', False) and not self.database.exists():
                # 0.11.7: a base foi apagada/movida com a ponte aberta: não cria em silêncio uma fila vazia.
                raise MissingDatabase("A base de dados da fila local desapareceu (apagada ou movida). Nenhum envio foi repetido; "
                                      "fecha o Chrome e reabre a app para a recriar.")
            db = sqlite3.connect(self.database, timeout=min(5.0, remaining), isolation_level=None)
            db.row_factory = sqlite3.Row
            try:
                db.execute("PRAGMA journal_mode=WAL")
                db.execute("PRAGMA synchronous=FULL")
                if write:
                    db.execute("BEGIN IMMEDIATE")
                break
            except sqlite3.OperationalError as error:
                db.close()
                if not is_locked(error) or time.monotonic() + delay >= deadline:
                    raise
                time.sleep(delay)
                delay = min(delay * 2, 1.0)
        try:
            yield db
            if write:
                db.execute("COMMIT")
        except BaseException:
            if db.in_transaction:
                db.execute("ROLLBACK")
            raise
        finally:
            db.close()

    def _event(self, db, job_id, kind, data, event_id=None):
        """Faz a deduplicação exata dos acontecimentos reentregues depois de uma reconexão."""
        event_id = event_id or uuid.uuid4().hex
        encoded = json_text(data)
        previous = db.execute("SELECT job_id,kind,data FROM events WHERE event_id=?", (event_id,)).fetchone()
        if previous:
            if (previous["job_id"], previous["kind"], previous["data"]) != (job_id, kind, encoded):
                raise ValueError("O identificador deste evento já foi usado para outro conteúdo.")
            return False
        db.execute("INSERT INTO events(event_id,job_id,at,kind,data) VALUES(?,?,?,?,?)",
                   (event_id, job_id, now_iso(), kind, encoded))
        return True

    def _row(self, db, job_id):
        """Recusa identificadores desconhecidos em vez de criar uma tarefa a partir de mensagens da página."""
        row = db.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        if row is None:
            raise ValueError("A tarefa não existe nesta fila local.")
        return row

    @staticmethod
    def _data(row):
        """Lê os dados de uma linha; uma linha ilegível levanta CorruptJob com uma mensagem clara."""
        try:
            data = json.loads(row["data"])
            receipt = json.loads(row["receipt"]) if row["receipt"] else None
        except (TypeError, ValueError) as error:
            raise CorruptJob(f"A tarefa {str(row['id'])[:8]} tem dados corrompidos na fila local. Foi posta de parte "
                             "(não foi apagada) e não será reenviada automaticamente; revê-a no Studio.") from error
        if not isinstance(data, dict) or receipt is not None and not isinstance(receipt, dict):
            raise CorruptJob(f"A tarefa {str(row['id'])[:8]} tem dados corrompidos na fila local. Foi posta de parte "
                             "(não foi apagada) e não será reenviada automaticamente; revê-a no Studio.")
        return data, receipt

    def _jobs(self, rows):
        """Converte várias linhas; uma linha corrompida é saltada (e registada) sem esconder as restantes."""
        jobs, corrupt = [], []
        for row in rows:
            try:
                jobs.append(self._job(row))
            except CorruptJob:
                corrupt.append(row)
        if corrupt:
            self._quarantine(corrupt)
        return jobs

    def _quarantine(self, rows):
        """Regista uma única vez cada linha corrompida; a linha fica intacta (o identificador e a impressão
        digital continuam a impedir um envio duplicado do mesmo ficheiro)."""
        try:
            with self.connection(write=True) as db:
                for row in rows:
                    marker = "corrupt:" + str(row["id"]) + ":" + hashlib.sha256(str(row["data"]).encode()).hexdigest()[:16]
                    if not db.execute("SELECT 1 FROM events WHERE event_id=?", (marker,)).fetchone():
                        self._event(db, row["id"], "corrupt_job_quarantined",
                                    {"message": "Reparado automaticamente: tarefa com dados ilegíveis posta de parte; "
                                                "as outras tarefas continuam disponíveis."}, marker)
        except sqlite3.Error:
            pass  # o registo é só diagnóstico; nunca impede a leitura das tarefas saudáveis

    def _job(self, row):
        """Devolve a fotografia imutável do ficheiro e o estado atual, sem expor segredos de ligação."""
        data, receipt = self._data(row)
        job=dict(data, state=row["state"], video_id=row["video_id"],
                    created_at=row["created_at"], updated_at=row["updated_at"], attempt=row["attempt"],
                    has_receipt=bool(row["receipt"]), receipt=receipt)
        job.setdefault('control_revision',0);job.setdefault('observation_epoch',0);job.setdefault('revision',0)
        job.setdefault('last_review_sig','');job.setdefault('same_review_count',0)
        job['intent']='paused' if job.get('stop_requested') else 'running'
        job['observation_state']='paused' if job.get('stop_requested') else job.get('observation_state') or ('recovering' if row['state']=='review' and row['video_id'] and job.get('settings_saved') else 'syncing')
        if job.get('observation_state')=='healthy' and time.time()-job.get('last_observed_at',0)>90:
            job['observation_state']='stale'
        # Uma revisão sem ID precisa de outra ação que uma observação de upload já identificado.
        action=None
        if row['state']=='review' and not job.get('receipt') and not job.get('ui_receipt'):
            if job.get('settings_saved') and (job.get('ui_upload_seen') or job.get('file_selected')) and job.get('video_id'):
                action='observe_existing'
            elif job.get('file_selected') or job.get('selection_dispatched'):
                # 0.11.5: o caminho já foi entregue ao seletor (mesmo sem confirmação): nunca é uma seleção por confirmar.
                action='resume_preparation'
            elif not job.get('video_id'):
                # Uma falha ANTES de escolher o ficheiro (tentativa 0) também é uma seleção por confirmar.
                if job.get('review_reason')=='environment_blocked' and not job.get('selection_retry_authorized'):
                    action='fix_environment'  # outra extensão impede escolher o ficheiro: repetir sozinho não resolve
                else:
                    action='retry_ready' if job.get('selection_retry_authorized') else 'confirm_selection'
        job['recovery_action']=action
        return job

    STARTED_MARKS = ('file_selected', 'selection_dispatched', 'settings_saved', 'ui_receipt')

    @classmethod
    def _started(cls, row):
        """Uma linha conta como envio registado se já teve tentativa, ID, recibo ou ficheiro entregue ao Studio."""
        data, _ = cls._data(row)
        return bool(row['attempt'] or row['video_id'] or row['receipt'] or any(data.get(key) for key in cls.STARTED_MARKS))

    @staticmethod
    def _same_file(data, other):
        """Identidade do ficheiro (caminho normalizado + tamanho + mtime), independente do canal."""
        return (os.path.normcase(str(data.get('filepath', ''))) == os.path.normcase(str(other.get('filepath', '')))
                and data.get('file_size') == other.get('file_size') and data.get('mtime_ns') == other.get('mtime_ns'))

    def _file_twin(self, db, data, exclude_id=None):
        """0.11.5: outra linha do MESMO ficheiro que já tem um envio registado (impede duplicados entre lotes/canais)."""
        for row in db.execute("SELECT * FROM jobs WHERE id<>? ORDER BY created_at", (exclude_id or '',)).fetchall():
            try:
                if self._same_file(data, self._data(row)[0]) and self._started(row):
                    return row
            except CorruptJob:
                continue  # linha ilegível: a impressão digital única continua a proteger o mesmo ficheiro/canal
        return None

    def enqueue(self, filepath, channel_id, title, description, privacy="unlisted", duration=0,
                max_gb=None, allow_publish=False, job_id=None, auto_start=False, playlist=None):
        """Aceita tarefas apenas da interface local futura/CLI, conservando os limites e o canal esperados."""
        path = Path(filepath).resolve(strict=True)
        if path.stat().st_size > 256_000_000_000:
            raise ValueError('O ficheiro ultrapassa o máximo de 256 GB do YouTube.')
        if not path.is_file() or path.suffix.lower() not in {".mp4", ".mkv", ".mov", ".webm", ".avi"}:
            raise ValueError("Escolhe um ficheiro de vídeo local existente.")
        stat = path.stat()
        if stat.st_size <= 0 or not CHANNEL.fullmatch(str(channel_id)):
            raise ValueError("O ficheiro está vazio ou o ID do canal é inválido.")
        if privacy not in {"private", "unlisted", "public"}:
            raise ValueError("A privacidade deve ser private, unlisted ou public.")
        duration = float(duration)
        if not math.isfinite(duration) or not 0 < duration <= 43200:
            raise ValueError("Indica a duração real do vídeo, superior a zero e até 12 horas.")
        if max_gb is not None:
            maximum = float(max_gb) * 1024**3
            if not math.isfinite(maximum) or maximum <= 0 or stat.st_size > maximum:
                raise ValueError("O ficheiro ultrapassa o máximo de GB definido.")
        if not isinstance(title, str) or not title.strip() or len(title) > 100 or any(c in title for c in "<>\r\n"):
            raise ValueError("O título deve ter 1 a 100 caracteres, sem quebras de linha nem < ou >.")
        if not isinstance(description, str):
            raise ValueError("A descrição deve ser texto.")
        if playlist is not None and (not isinstance(playlist, str) or len(playlist.strip()) > 150
                                     or any(c in playlist for c in "<>\r\n")):
            raise ValueError("O nome da playlist deve ter até 150 caracteres, sem quebras de linha nem < ou >.")
        identifier = job_id or uuid.uuid4().hex
        if not re.fullmatch(r"[a-f0-9]{32}", identifier):
            raise ValueError("O lote deve ter um identificador hexadecimal de 32 caracteres.")
        marker = "VideoStudio-ID: " + identifier
        marked = description.rstrip() + ("\n\n" if description.strip() else "") + marker
        if len(marked.encode("utf-8")) > 5000 or any(c in marked for c in "<>"):
            raise ValueError("A descrição, incluindo o identificador do lote, deve caber em 5000 bytes e não conter < ou >.")
        fingerprint = hashlib.sha256(json_text([os.path.normcase(str(path)), stat.st_size, stat.st_mtime_ns, channel_id]).encode()).hexdigest()
        data = {"id": identifier, "filepath": str(path), "filename": path.name, "file_size": stat.st_size,
                "mtime_ns": stat.st_mtime_ns, "channel_id": channel_id, "title": title.strip(), "description": marked,
                "privacy": privacy, "duration_seconds": duration, "max_gb": max_gb,
                "allow_publish": bool(allow_publish), "auto_start": bool(auto_start), "marker": marker, "version": VERSION}
        if playlist and playlist.strip():
            data["playlist"] = playlist.strip()  # opcional: a extensão escolhe esta playlist se já existir no canal
        with self.connection(write=True) as db:
            existing = db.execute("SELECT * FROM jobs WHERE fingerprint=? OR id=?", (fingerprint, identifier)).fetchone()
            if existing:
                if existing["fingerprint"] != fingerprint:
                    # O mesmo lote pode ter passado para o canal com sessão iniciada no Chrome.
                    previous = self._data(existing)[0]
                    moved = hashlib.sha256(json_text([os.path.normcase(str(path)), stat.st_size, stat.st_mtime_ns,
                                                      previous.get("channel_id")]).encode()).hexdigest()
                    if previous.get("retargeted_from") != channel_id or moved != existing["fingerprint"]:
                        raise ValueError("Este ID já pertence a outro ficheiro/canal.")
                self._event(db, existing["id"], "duplicate_prevented", {"reason": "same_file_signature_and_channel"})
                return self._job(existing)
            twin = self._file_twin(db, data)
            if twin:
                # 0.11.5: o mesmo ficheiro já tem um envio registado noutro lote/canal: devolve-o em vez de criar outro.
                self._event(db, twin["id"], "duplicate_prevented", {"reason": "same_file_already_started"})
                return self._job(twin)
            stamp = now_iso()
            db.execute("INSERT INTO jobs(id,data,state,created_at,updated_at,fingerprint) VALUES(?,?,?,?,?,?)",
                       (identifier, json_text(data), "queued", stamp, stamp, fingerprint))
            self._event(db, identifier, "queued", {"file_size": stat.st_size, "duration_seconds": duration,
                         "privacy": privacy, "channel_id": channel_id, "max_gb": max_gb, "allow_publish": bool(allow_publish)})
            return self._job(self._row(db, identifier))

    # ─── Registo de merges partilhado entre versões da app e a extensão ────────
    MERGE_FIELDS = ("output", "output_size", "output_mtime_ns", "output_exists", "sources", "duration",
                    "export", "privacy", "title", "status", "error", "upload_mode", "channel_id",
                    "recorded_by", "flow")

    def record_merge(self, record):
        """Guarda/atualiza um merge (fontes, saída, estado e ID do vídeo); nunca apaga entradas.

        Um ID de vídeo conhecido nunca é substituído por vazio e um merge completo
        nunca volta a "incompleto" só porque a saída foi limpa depois do envio.
        """
        if not isinstance(record, dict):
            raise ValueError("Registo de merge inválido.")
        identifier = str(record.get("id", ""))
        if not re.fullmatch(r"[a-f0-9]{32}", identifier):
            raise ValueError("O merge precisa de um identificador hexadecimal de 32 caracteres.")
        sources_key = str(record.get("sources_key", ""))
        if not re.fullmatch(r"[a-f0-9]{64}", sources_key):
            raise ValueError("Assinatura das fontes inválida.")
        video_id = record.get("video_id")
        video_id = video_id if isinstance(video_id, str) and VIDEO.fullmatch(video_id) else None
        data = {name: record.get(name) for name in self.MERGE_FIELDS if record.get(name) is not None}
        data["output"] = str(data.get("output", ""))[:1000]
        output_key = os.path.normcase(os.path.normpath(data["output"])) if data["output"] else ""
        stamp = now_iso()
        with self.connection(write=True) as db:
            row = db.execute("SELECT * FROM merges WHERE id=?", (identifier,)).fetchone()
            previous = json.loads(row["data"]) if row else {}
            merged = dict(previous, **data)
            complete = bool(record.get("complete")) or bool(row and row["complete"])
            video_id = video_id or (row["video_id"] if row else None)
            state = str(record.get("status") or (row["state"] if row else "local"))[:40]
            if row:
                if (json_text(merged), int(complete), video_id, state, sources_key) == (row["data"], row["complete"], row["video_id"], row["state"], row["sources_key"]):
                    return self._merge(row)
                db.execute("UPDATE merges SET sources_key=?,output_key=?,state=?,complete=?,video_id=?,data=?,updated_at=? WHERE id=?",
                           (sources_key, output_key, state, int(complete), video_id, json_text(merged), stamp, identifier))
            else:
                db.execute("INSERT INTO merges(id,sources_key,output_key,state,complete,video_id,data,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
                           (identifier, sources_key, output_key, state, int(complete), video_id, json_text(merged), stamp, stamp))
            if not row or (video_id and video_id != row["video_id"]) or (complete and not row["complete"]):
                self._event(db, None, "merge_recorded", {"merge_id": identifier, "state": state, "complete": complete,
                                                          "video_id": video_id, "clips": len(merged.get("sources") or [])})
            return self._merge(db.execute("SELECT * FROM merges WHERE id=?", (identifier,)).fetchone())

    @staticmethod
    def _merge(row):
        return dict(json.loads(row["data"]), id=row["id"], sources_key=row["sources_key"], state=row["state"],
                    complete=bool(row["complete"]), video_id=row["video_id"], created_at=row["created_at"], updated_at=row["updated_at"])

    def list_merges(self, limit=5000):
        """Todos os merges conhecidos, mais recentes primeiro."""
        with self.connection() as db:
            rows = db.execute("SELECT * FROM merges ORDER BY updated_at DESC LIMIT ?", (max(1, min(int(limit), 20000)),)).fetchall()
            return [self._merge(row) for row in rows]

    def find_merges(self, sources_key):
        """Merges com exatamente as mesmas fontes, na mesma ordem (completos primeiro)."""
        with self.connection() as db:
            rows = db.execute("SELECT * FROM merges WHERE sources_key=? ORDER BY complete DESC, updated_at DESC", (str(sources_key),)).fetchall()
            return [self._merge(row) for row in rows]

    def history_snapshot(self):
        """Fotografia completa para o histórico permanente da extensão (sem descrições longas)."""
        with self.connection() as db:
            jobs = [{key: value for key, value in job.items() if key not in {'description', 'receipt'}}
                    for job in self._jobs(db.execute("SELECT * FROM jobs ORDER BY created_at DESC").fetchall())]
        return {"jobs": jobs, "merges": self.list_merges()}

    EXPIRED = "SELECT * FROM jobs WHERE lease_until>0 AND lease_until<? AND state IN ('claimed','preparing','uploading')"

    def list_jobs(self):
        """Não devolve uma tarefa abandonada a queued: uma sessão interrompida exige revisão para evitar duplicados.

        Só pede o bloqueio de escrita quando há reservas expiradas; caso contrário é uma leitura simples
        (em WAL não espera por outro processo que esteja a escrever)."""
        with self.connection() as db:
            if not db.execute(self.EXPIRED, (time.time(),)).fetchone():
                return self._jobs(db.execute("SELECT * FROM jobs ORDER BY created_at DESC LIMIT 100").fetchall())
        with self.connection(write=True) as db:
            for row in db.execute(self.EXPIRED, (time.time(),)).fetchall():
                try:
                    data=self._data(row)[0]
                except CorruptJob:
                    # Sem dados legíveis: nunca volta à fila sozinha; fica em revisão sem reserva.
                    db.execute("UPDATE jobs SET state='review',lease_until=0,updated_at=? WHERE id=?", (now_iso(), row["id"]))
                    continue
                if (not row['attempt'] and not row['video_id'] and not row['receipt']
                        and not any(data.get(key) for key in self.STARTED_MARKS)):
                    # Reserva expirada antes de qualquer tentativa: o ficheiro nunca chegou ao Studio,
                    # por isso volta à fila sem risco de duplicado (nova reserva normal).
                    db.execute("UPDATE jobs SET state='queued',lease_owner=NULL,lease_until=0,updated_at=? WHERE id=?",
                               (now_iso(), row["id"]))
                    self._event(db, row["id"], "claim_expired_requeued", {"reason": "no_attempt_no_selection"})
                    continue
                if row['video_id'] and data.get('settings_saved'):
                    data.update(observation_state='recovering',observation_error='A ligação de acompanhamento expirou; o estado do envio será conferido.',revision=data.get('revision',0)+1)
                    db.execute('UPDATE jobs SET data=?,lease_until=0 WHERE id=?',(json_text(data),row['id']))
                    self._event(db,row['id'],'observation_lost',{'reason':'lease_expired_transport_unchanged'})
                    continue
                db.execute("UPDATE jobs SET state='review',lease_until=0,updated_at=? WHERE id=?", (now_iso(), row["id"]))
                self._event(db, row["id"], "recovery_required", {"reason": "connection_lost_no_automatic_reupload"})
            rows = db.execute("SELECT * FROM jobs ORDER BY created_at DESC LIMIT 100").fetchall()
        return self._jobs(rows)

    def get(self, job_id):
        """Consulta uma tarefa sem modificar nem reabrir o vídeo no canal."""
        with self.connection() as db:
            job=self._job(self._row(db, job_id))
            if job['state']=='review' and not job.get('review_message'):
                event=db.execute("SELECT data FROM events WHERE job_id=? AND kind='review_required' ORDER BY seq DESC LIMIT 1",(job_id,)).fetchone()
                if event:job['review_message']=meta_json(event['data'],{}).get('message')
            return job

    def retarget_queued(self, channel_id):
        """Passa lotes ainda nunca iniciados e SEM canal configurado para o canal com sessão iniciada no Chrome.

        Só toca em tarefas em fila, sem tentativa, sem ID de vídeo e sem recibo: não há risco
        de duplicar um envio. O canal original fica em `retargeted_from`."""
        if not re.fullmatch(r"UC[A-Za-z0-9_-]{22}", str(channel_id or "")):
            return []
        moved = []
        with self.connection(write=True) as db:
            rows = db.execute("SELECT * FROM jobs WHERE state='queued' AND attempt=0 AND (video_id IS NULL OR video_id='') AND (receipt IS NULL OR receipt='')").fetchall()
            for row in rows:
                try:
                    data = self._data(row)[0]
                except CorruptJob:
                    continue
                if data.get("channel_id") == channel_id or data.get("stop_requested"):
                    continue
                if CHANNEL.fullmatch(str(data.get("channel_id") or "")):
                    # 0.11.7: um lote com canal escolhido nunca muda em silêncio para o canal aberto noutro separador;
                    # o claim recusa-o com o motivo «canal diferente», que chega à app.
                    continue
                fingerprint = hashlib.sha256(json_text([os.path.normcase(data["filepath"]), data["file_size"], data["mtime_ns"], channel_id]).encode()).hexdigest()
                if db.execute("SELECT 1 FROM jobs WHERE fingerprint=? AND id<>?", (fingerprint, row["id"])).fetchone():
                    continue
                if self._file_twin(db, data, row["id"]):
                    continue  # 0.11.5: o mesmo ficheiro já tem um envio registado; não o passa para outro canal
                previous = data.get("channel_id")
                data.setdefault("retargeted_from", previous)
                data["channel_id"] = channel_id
                data["revision"] = int(data.get("revision", 0)) + 1
                db.execute("UPDATE jobs SET data=?,fingerprint=?,updated_at=? WHERE id=?", (json_text(data), fingerprint, now_iso(), row["id"]))
                self._event(db, row["id"], "channel_retargeted", {"from": previous, "to": channel_id, "reason": "chrome_signed_in_account"})
                moved.append(row["id"])
        return moved

    def browser_state(self, channel_id=None, channel_name=None):
        """Guarda o canal efetivamente observado no Studio para a app o reconhecer automaticamente."""
        with self.connection(write=channel_id is not None) as db:
            row = db.execute("SELECT value FROM meta WHERE key='browser'").fetchone()
            state = meta_json(row['value'], {}) if row else {}
            if channel_id is not None:
                if not CHANNEL.fullmatch(str(channel_id)):
                    raise ValueError('O Studio não apresentou um canal válido.')
                state = {'channel_id': channel_id, 'channel_name': safe_text(channel_name or '', 120), 'seen_at': time.time()}
                db.execute("INSERT INTO meta(key,value) VALUES('browser',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (json_text(state),))
            return state

    def extension_heartbeat(self, extension_version=None, protocol=None):
        """Sem argumentos lê; com argumentos guarda a última vez que a extensão falou com a ponte."""
        with self.connection(write=extension_version is not None, lock_wait=2.0 if extension_version is not None else None) as db:
            if extension_version is not None:
                state = {'at': time.time(), 'extension_version': safe_text(extension_version or '', 20),
                         'protocol': safe_text(protocol or '', 20)}
                db.execute("INSERT INTO meta(key,value) VALUES('extension_heartbeat',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                           (json_text(state),))
                return state
            row = db.execute("SELECT value FROM meta WHERE key='extension_heartbeat'").fetchone()
            return meta_json(row['value'], {}) if row else {}

    def runtime_active(self):
        """Só pedidos recentes e autorizados de envio justificam manter o portátil acordado."""
        with self.connection() as db:
            rows=db.execute("SELECT data FROM jobs WHERE state IN ('claimed','preparing','uploading') AND lease_until>?",(time.time(),)).fetchall()
            return any(not meta_json(row['data'], {}).get('stop_requested') for row in rows)

    def request_workspace(self, foreground=False):
        """Pede à extensão um grupo próprio; abrir a app não deve trocar o separador atual do Chrome."""
        request={'id':uuid.uuid4().hex,'foreground':bool(foreground),'at':now_iso()}
        with self.connection(write=True) as db:
            db.execute("INSERT INTO meta(key,value) VALUES('workspace_request',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                       (json_text(request),))
            self._event(db,None,'workspace_requested',{'foreground':request['foreground']})
        return request

    def workspace_request(self, completed_id=None):
        """Confirma o pedido exato, sem perder outro pedido que tenha chegado entretanto da app."""
        with self.connection(write=completed_id is not None) as db:
            row=db.execute("SELECT value FROM meta WHERE key='workspace_request'").fetchone()
            request=meta_json(row['value'],None) if row else None
            if request is not None and not isinstance(request.get('id'),str):
                request=None  # pedido ilegível: ignorado; a app volta a pedir o grupo quando precisar
            if request and completed_id==request['id']:
                db.execute("DELETE FROM meta WHERE key='workspace_request'")
                self._event(db,None,'workspace_opened',{'foreground':request['foreground']})
                return None
            return request

    def runtime_event(self, kind, detail):
        """Conserva o rasto da proteção e do regresso da suspensão, sem comandos públicos novos."""
        with self.connection(write=True) as db:
            self._event(db,None,kind,detail)

    # ─── 0.11.7: registo de erros da extensão e da ponte, para a página «Erros» da app ───
    ERROR_KEEP = 200
    ERROR_LEVELS = {'error', 'warning', 'recovered'}
    ERROR_SOURCES = {'extensão', 'ponte'}

    def record_extension_errors(self, entries, source='extensão'):
        """Guarda erros/ocorrências em meta['extension_errors'] = {"updated_at": s, "entries": [...]}.

        Cada entrada: id (32 hex), at/last_at (ISO UTC), count, level (error|warning|recovered), source
        (extensão|ponte), flow, step, job_id, message (PT, ≤300), detail (técnico, ≤1000), extension_version.
        Reenviar o mesmo id só atualiza count/last_at/detail. Ficam as 200 mais recentes."""
        if not isinstance(entries, list) or len(entries) > 50:
            raise ValueError('O registo de erros deve ser uma lista com até 50 entradas.')
        clean = []
        for entry in entries:
            if not isinstance(entry, dict) or not re.fullmatch(r'[a-f0-9]{32}', str(entry.get('id', ''))):
                raise ValueError('Entrada do registo de erros inválida.')
            message = safe_text(entry.get('message') or '', 300).strip()
            if not message:
                raise ValueError('Entrada do registo de erros sem mensagem.')
            count = entry.get('count', 1)
            count = count if isinstance(count, int) and not isinstance(count, bool) and 0 < count < 10**7 else 1
            job_id = str(entry.get('job_id') or '')
            level = entry.get('level') if entry.get('level') in self.ERROR_LEVELS else 'error'
            text = lambda key, limit: safe_text(entry.get(key), limit) if isinstance(entry.get(key), str) and entry.get(key) else None
            clean.append({'id': entry['id'], 'at': text('at', 40) or now_iso(), 'last_at': text('last_at', 40) or text('at', 40) or now_iso(),
                          'count': count, 'level': level, 'source': source if source in self.ERROR_SOURCES else 'extensão',
                          'flow': text('flow', 40) or 'geral', 'step': text('step', 160), 'message': message,
                          'detail': text('detail', 1000), 'job_id': job_id if re.fullmatch(r'[a-f0-9]{32}', job_id) else None,
                          'extension_version': text('extension_version', 20), 'received_at': now_iso()})
        with self.connection(write=True) as db:
            row = db.execute("SELECT value FROM meta WHERE key='extension_errors'").fetchone()
            stored = meta_json(row['value'], {}) if row else {}
            current = [item for item in stored.get('entries', []) if isinstance(item, dict) and item.get('id')]
            index = {item['id']: position for position, item in enumerate(current)}
            for entry in clean:
                if entry['id'] in index:
                    previous = current[index[entry['id']]]
                    previous.update(count=max(previous.get('count', 1), entry['count']), last_at=entry['last_at'],
                                    detail=entry['detail'] or previous.get('detail'), received_at=entry['received_at'])
                    continue
                current.append(entry)
                index[entry['id']] = len(current) - 1
                known = entry['job_id'] and db.execute("SELECT 1 FROM jobs WHERE id=?", (entry['job_id'],)).fetchone()
                marker = 'error:' + entry['id']
                if not db.execute("SELECT 1 FROM events WHERE event_id=?", (marker,)).fetchone():
                    self._event(db, entry['job_id'] if known else None, 'extension_error',
                                {key: entry[key] for key in ('level', 'source', 'flow', 'step', 'message', 'detail')}, marker)
            current = current[-self.ERROR_KEEP:]
            db.execute("INSERT INTO meta(key,value) VALUES('extension_errors',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                       (json_text({'updated_at': time.time(), 'entries': current}),))
        return len(clean)

    def extension_errors(self):
        """Lê o registo de erros da extensão/ponte (mais recentes no fim)."""
        with self.connection() as db:
            row = db.execute("SELECT value FROM meta WHERE key='extension_errors'").fetchone()
            stored = meta_json(row['value'], {}) if row else {}
            return [item for item in stored.get('entries', []) if isinstance(item, dict)]

    def check_file(self, job):
        """Confirma que o ficheiro ainda é o mesmo antes de o entregar ao seletor do Chrome."""
        try:
            stat = Path(job["filepath"]).stat()
        except (FileNotFoundError, NotADirectoryError):
            # 0.11.7: ficheiro apagado/movido não é transitório (antes: OSError repetível bloqueava a fila de saída).
            raise ValueError("O vídeo já não está no caminho da fila (apagado ou movido). Nada foi enviado outra vez; "
                             "repõe o ficheiro ou cria o lote de novo.") from None
        except PermissionError:
            raise ValueError("Sem permissão para ler o vídeo da fila. Nada foi enviado outra vez; verifica o ficheiro.") from None
        if [stat.st_size, stat.st_mtime_ns] != [job["file_size"], job["mtime_ns"]]:
            raise ValueError("O vídeo foi alterado depois de entrar na fila; o envio foi bloqueado.")
        if shutil.disk_usage(self.folder).free < 64 * 1024**2:
            raise ValueError("Falta espaço para guardar o relatório crítico. Não foi iniciado outro envio.")

    def set_auto_start(self, job_id, enabled):
        """A app pode retirar a autorização da sua tarefa; só tarefas nunca iniciadas voltam ao automático."""
        with self.connection(write=True) as db:
            row = self._row(db, job_id)
            data = json.loads(row['data'])
            if bool(enabled)!=not_paused(data):
                data['control_revision']=data.get('control_revision',0)+1
            data['observation_state']='paused' if not enabled else (data.get('observation_state') or 'syncing') if not data.get('stop_requested') else 'recovering' if row['attempt'] else 'syncing'
            data['revision']=data.get('revision',0)+1
            if enabled and row['state'] not in {'queued', 'claimed', 'preparing', 'uploading', 'review'}:
                return self._job(row)
            if enabled and row['state']=='claimed' and not data.get('stop_requested'):
                # A app pode retomar enquanto a extensão prepara a página; mantém a reserva já obtida.
                data.update(auto_start=True,stop_requested=False)
                db.execute('UPDATE jobs SET data=?,updated_at=? WHERE id=?',(json_text(data),now_iso(),job_id))
                self._event(db,job_id,'app_resumed',{'reason':'existing_claim_preserved'})
                return self._job(self._row(db,job_id))
            if enabled and row['attempt'] and not data.get('selection_retry_authorized'):
                # Retomar só volta a autorizar a observação/metadados da tentativa existente, nunca uma seleção nova.
                data.update(auto_start=False,stop_requested=False)
                if self.draft_resumable(row,data):
                    # 0.11.12: ficheiro já entregue e opções por guardar: Retomar é uma tentativa NOVA real de acabar o
                    # MESMO rascunho (Editar rascunho → … → Guardar), nunca outra seleção do ficheiro.
                    self._authorize_draft(db,job_id,data,'app_resume')
                    return self._job(self._row(db,job_id))
                self._event(db,job_id,'app_resumed',{'reason':'observe_existing_attempt_only'})
                db.execute('UPDATE jobs SET data=?,updated_at=? WHERE id=?',(json_text(data),now_iso(),job_id))
                return self._job(self._row(db,job_id))
            data.update(auto_start=bool(enabled), stop_requested=not enabled)
            self._event(db, job_id, 'app_resumed' if enabled else 'app_paused', {'reason': 'explicit_app_control'})
            db.execute('UPDATE jobs SET data=?,updated_at=? WHERE id=?', (json_text(data), now_iso(), job_id))
            if enabled:
                # Sem attempt_started confirmado, a seleção do ficheiro ainda não foi autorizada.
                db.execute("UPDATE jobs SET state='queued',lease_owner=NULL,lease_until=0 WHERE id=?", (job_id,))
            return self._job(self._row(db, job_id))

    @staticmethod
    def draft_resumable(row, data):
        """0.11.12: o ficheiro já foi entregue ao Studio (rascunho) e as opções ainda não foram guardadas."""
        return (row['state']=='review' and bool(row['attempt']) and not row['receipt'] and not data.get('ui_receipt')
                and not data.get('settings_saved') and bool(data.get('file_selected') or data.get('selection_dispatched')))

    @staticmethod
    def save_pending_draft(row, data):
        """0.15.42: ficheiro já no YouTube (entrega observada) com o Guardar falhado: o MESMO rascunho pode ser acabado."""
        return (row['state'] in {'received','processing','review'} and bool(row['attempt']) and not row['receipt']
                and save_pending(data) and bool(data.get('file_selected') or data.get('selection_dispatched')))

    def _authorize_draft(self, db, job_id, data, reason):
        data['draft_resumes']=int(data.get('draft_resumes') or 0)+1
        data.update(draft_resume_authorized=True,auto_start=False,stop_requested=False,observation_state='syncing',
                    control_revision=data.get('control_revision',0)+1,revision=data.get('revision',0)+1)
        self._event(db,job_id,'app_resumed',{'reason':'draft_resume','origin':reason,'draft_resumes':data['draft_resumes']})
        db.execute('UPDATE jobs SET data=?,updated_at=? WHERE id=?',(json_text(data),now_iso(),job_id))

    def authorize_draft_resume(self, job_id, reason='automatic'):
        """0.11.12: autoriza a extensão a abrir o rascunho do MESMO ID e acabar Detalhes → Visibilidade → Guardar."""
        with self.connection(write=True) as db:
            row=self._row(db,job_id)
            data=json.loads(row['data'])
            pending_save = self.save_pending_draft(row,data)
            if not self.draft_resumable(row,data) and not pending_save:
                raise ValueError('Este lote não tem um rascunho por acabar (ficheiro não entregue ou opções já guardadas).')
            reason_text = safe_text(reason,40)
            if reason_text == 'automatic':
                # Circuito persistente: o mesmo erro de revisão repetido já não volta a abrir o rascunho sozinho.
                # Retomas manuais ('app_resume' ou outra origem) nunca são recusadas aqui nem apagam o contador.
                try:
                    same = int(data.get('same_review_count') or 0)
                except (TypeError,ValueError):
                    same = 0
                last_sig = str(data.get('last_review_sig') or '')
                if same >= 3 and last_sig and _data_review_signature(data) == last_sig:
                    raise ValueError(f'Já foram feitas {same} tentativas automáticas com o mesmo erro; a retoma automática do rascunho foi recusada (circuito de segurança). Usa Retomar lote para tentar manualmente.')
            self._authorize_draft(db,job_id,data,reason_text)
            if pending_save and row['state']!='review':
                # 0.15.42: a extensão só abre rascunhos de tarefas em revisão. A entrega observada (ui_receipt)
                # e save_pending ficam guardados; o Guardar confirmado devolve a tarefa a «received».
                db.execute("UPDATE jobs SET state='review' WHERE id=?", (job_id,))
            return self._job(self._row(db,job_id))

    def app_verified(self, job_id, proof):
        """0.15.42: a app confirmou o vídeo pela API (processado, tamanho integral e privacidade certa) e retirou o lote.

        Fecha a tarefa na ponte (verified) para a extensão deixar de a acompanhar. Só aceita a prova do MESMO
        ID/tamanho/privacidade de uma entrega já registada; não autoriza nada por si (a limpeza já foi decidida na app)."""
        with self.connection(write=True) as db:
            row=self._row(db,job_id)
            if row['state']=='verified':
                return self._job(row)
            job=self._job(row)
            if (row['state'] not in {'received','processing','review','preparing','uploading'}
                    or not (row['receipt'] or job.get('ui_receipt')) or not isinstance(proof,dict)
                    or not VIDEO.fullmatch(str(row['video_id'] or '')) or proof.get('video_id')!=row['video_id']
                    or proof.get('file_size')!=job['file_size'] or proof.get('privacy')!=job['privacy']
                    or proof.get('upload_status')!='processed' or proof.get('processing_status')!='succeeded'):
                raise ValueError('A confirmação da app não corresponde a esta tarefa; a tarefa não foi fechada.')
            receipt=row['receipt'] or json_text({'source':'youtube_api_verified','video_id':row['video_id'],
                                                 'channel_id':job['channel_id'],'file_size':job['file_size'],
                                                 'privacy':job['privacy'],'verified_at':now_iso()})
            data=json.loads(row['data'])
            data.pop('draft_resume_authorized',None)
            data.update(observation_state='healthy',revision=data.get('revision',0)+1)
            db.execute("UPDATE jobs SET state='verified',receipt=?,data=?,lease_until=0,updated_at=? WHERE id=?",
                       (receipt,json_text(data),now_iso(),job_id))
            self._event(db,job_id,'app_verified',{'video_id':row['video_id'],'privacy':job['privacy'],'source':'youtube_api'})
            return self._job(self._row(db,job_id))

    MANUAL_LINK_BUSY = ('claimed', 'preparing', 'uploading')

    def manual_link(self, job_id, video_id, channel_id=None, origin='pasted_link', verified_match=None):
        """0.15.15: a pessoa colou o link do vídeo que JÁ está no YouTube (o lote deu erro ou ficou preso).

        Grava o ID e uma prova de origem «manual», passa a tarefa a «received» e retira todas as retomas
        automáticas (nunca volta a «queued», nunca é reenviada). A limpeza continua a exigir a verificação
        normal (processado + tamanho + privacidade) feita pela app ou pela extensão."""
        if not VIDEO.fullmatch(str(video_id or '')):
            raise ValueError('O ID do vídeo é inválido.')
        with self.connection(write=True) as db:
            row = self._row(db, job_id)
            data = self._data(row)[0]
            if channel_id and channel_id not in {data.get('channel_id'), data.get('retargeted_from')}:
                raise ValueError('Esse vídeo é de outro canal; a tarefa não foi alterada.')
            if row['state'] == 'verified':
                if row['video_id'] == video_id:
                    return self._job(row)
                raise ValueError('Esta tarefa já foi verificada com outro vídeo; não é alterada.')
            if row['state'] in self.MANUAL_LINK_BUSY and row['lease_owner'] and row['lease_until'] > time.time():
                raise ValueError('A extensão está a trabalhar nesta tarefa agora. Espera que pare (ou pára o lote) e cola o link depois.')
            previous, receipt = row['video_id'], row['receipt']
            if previous and previous != video_id:
                history = [value for value in [*(data.get('previous_video_ids') or []), previous] if value]
                data['previous_video_ids'] = history[-5:]
                if receipt:
                    data['previous_receipt'] = json.loads(receipt)
                    receipt = None  # o recibo antigo é de outro vídeo: não pode servir de prova deste
            for key in ('selection_retry_authorized', 'review_reason', 'review_message'):
                data.pop(key, None)
            data.update(ui_receipt={'source': 'manual', 'origin': safe_text(origin, 40), 'video_id': video_id,
                                    'channel_id': data.get('channel_id'), 'file_size': data.get('file_size'),
                                    'verified_match': verified_match, 'linked_at': now_iso()},
                        manual_link=True, auto_start=False, stop_requested=False, observation_state='syncing',
                        control_revision=data.get('control_revision', 0) + 1, revision=data.get('revision', 0) + 1)
            self._event(db, job_id, 'manual_link', {'video_id': video_id, 'previous_video_id': previous, 'origin': safe_text(origin, 40),
                                                    'previous_state': row['state'], 'verified_match': verified_match})
            db.execute("UPDATE jobs SET data=?,state='received',video_id=?,receipt=?,lease_owner=NULL,lease_until=0,updated_at=? WHERE id=?",
                       (json_text(data), video_id, receipt, now_iso(), job_id))
            return self._job(self._row(db, job_id))

    def authorize_selection_retry(self, job_id, reason='explicit'):
        """Autoriza uma seleção nova depois de uma revisão, conservando todas as tentativas anteriores.

        Uma falha antes de escolher o ficheiro (tentativa 0) não tem risco de duplicado: pode voltar à fila.
        Só a repetição automática é travada pelo circuito do mesmo erro de revisão repetido."""
        with self.connection(write=True) as db:
            row=self._row(db,job_id)
            job=self._job(row)
            if (row['state']!='review' or row['video_id'] or row['receipt']
                    or job.get('file_selected') or job.get('selection_dispatched') or job.get('settings_saved') or job.get('ui_receipt')):
                raise ValueError('Este lote já tem um ficheiro/ID confirmado. Usa Rever envio; não pode repetir a seleção.')
            self.check_file(job)
            data=json.loads(row['data'])
            reason_text=safe_text(reason,40)
            if reason_text=='automatic':
                # Circuito persistente: o mesmo erro de revisão repetido já não volta a selecionar o ficheiro sozinho.
                # Retomas manuais nunca são recusadas aqui nem apagam o contador.
                try:
                    same=int(data.get('same_review_count') or 0)
                except (TypeError,ValueError):
                    same=0
                last_sig=str(data.get('last_review_sig') or '')
                if same>=3 and last_sig and _data_review_signature(data)==last_sig:
                    raise ValueError('Tentativas automáticas paradas: o mesmo erro de revisão já se repetiu 3 vezes seguidas. '
                                     'Confirma o Chrome e usa Retomar lote para tentar manualmente.')
            data.pop('review_reason',None)
            data.update(selection_retry_authorized=True,auto_start=True,stop_requested=False,
                        control_revision=data.get('control_revision',0)+1,revision=data.get('revision',0)+1,observation_state='syncing')
            self._event(db,job_id,'selection_retry_authorized',
                        {'reason':'automatic_after_preparation_failure' if reason_text=='automatic' else 'explicit_app_action_after_channel_review',
                         'previous_attempts':row['attempt']})
            db.execute("UPDATE jobs SET data=?,state='queued',lease_owner=NULL,lease_until=0,updated_at=? WHERE id=?",
                       (json_text(data),now_iso(),job_id))
            return self._job(self._row(db,job_id))

    def claim(self, job_id, owner, channel_id):
        """Autoriza um único separador/canal e grava a reserva antes de permitir selecionar o vídeo."""
        with self.connection(write=True) as db:
            row = self._row(db, job_id)
            job = self._job(row)
            if job["channel_id"] != channel_id:
                raise ValueError(f"Canal diferente: o Studio aberto está no canal {safe_text(channel_id, 40)}, mas este lote é para o "
                                 f"canal {job['channel_id']}. Nada foi enviado; troca de conta no Chrome ou cria o lote para este canal.")
            if row["state"] != "queued" or row["attempt"] and not job.get('selection_retry_authorized'):
                raise ValueError("Este lote já foi iniciado ou precisa de revisão; não será reenviado automaticamente.")
            if job.get('stop_requested'):
                raise ValueError('A app retirou a autorização deste lote. Retoma primeiro na app.')
            twin = self._file_twin(db, json.loads(row['data']), job_id)
            if twin:
                raise ValueError(f"Este ficheiro já tem um envio registado (lote {twin['id'][:8]}): não começo outro para não duplicar. "
                                 "Usa Retomar lote/Rever envio no Studio.")
            self.check_file(job)
            db.execute("UPDATE jobs SET state='claimed',lease_owner=?,lease_until=?,updated_at=? WHERE id=?",
                       (owner, time.time() + 120, now_iso(), job_id))
            self._event(db, job_id, "claimed", {"channel_id": channel_id})
            return self._job(self._row(db, job_id))

    def heartbeat(self, job_id, owner, control_revision=None, observation_epoch=None):
        """Renova só a reserva pertencente à ligação que iniciou a tarefa."""
        with self.connection(write=True) as db:
            row = self._row(db, job_id)
            if row["lease_owner"] != owner:
                raise ValueError("Esta ligação não é dona da tarefa.")
            job=self._job(row)
            if job.get('stop_requested') or (control_revision is not None and control_revision!=job['control_revision']) or (observation_epoch is not None and observation_epoch!=job['observation_epoch']):
                raise ValueError('A reserva pertence a uma autorização/observação substituída ou parada.')
            db.execute("UPDATE jobs SET lease_until=? WHERE id=?", (time.time() + 120, job_id))
        return {"ok": True}

    def observer_claim(self,job_id,owner,control_revision):
        """Uma observação nova invalida callbacks antigos sem criar uma tentativa de upload."""
        with self.connection(write=True) as db:
            row=self._row(db,job_id);job=self._job(row)
            if row['lease_owner']!=owner or job.get('stop_requested') or control_revision!=job['control_revision'] or not row['attempt']:
                raise ValueError('A autorização ou o proprietário da observação mudou.')
            data=json.loads(row['data']);data.update(observation_epoch=job['observation_epoch']+1,
                observation_state='syncing',revision=job['revision']+1)
            db.execute('UPDATE jobs SET data=?,lease_until=? WHERE id=?',(json_text(data),time.time()+120,job_id))
            self._event(db,job_id,'observer_claimed',{'observation_epoch':data['observation_epoch']})
            return self._job(self._row(db,job_id))

    def report(self, job_id, owner, kind, payload, event_id):
        """Valida transições e provas; percentagens, títulos ou metadados isolados nunca confirmam entrega."""
        allowed = {"attempt_started", "settings_applied", "upload_progress", "video_observed", "upload_received",
                   "processing_pending", "processing_verified", "review_required", "stopped", "ui_notice", "settings_saved", "ui_delivery_confirmed", "observation_resumed", "preparation_resumed", "transfer_stage", "file_selected", "selection_dispatched", "observation_state"}
        if kind not in allowed or not isinstance(payload, dict) or not re.fullmatch(r"[A-Za-z0-9:_-]{8,100}", str(event_id)):
            raise ValueError("O evento ou o identificador são inválidos.")
        with self.connection(write=True) as db:
            row = self._row(db, job_id)
            # Uma reentrega já confirmada pode chegar por outra ligação, sem repetir a alteração de estado.
            previous = db.execute("SELECT job_id,kind,data FROM events WHERE event_id=?", (event_id,)).fetchone()
            clean = self._clean_payload(payload)
            if previous:
                self._event(db, job_id, kind, clean, event_id)
                return self._job(row)
            processing_proof = kind in {'processing_pending', 'processing_verified'}
            # 0.15.42: depois da entrega (received/processing) a reserva de uma ligação antiga expirada deixa de
            # bloquear para sempre a prova de processamento; a nova ligação passa a ser a dona.
            adopt = (row["lease_owner"] != owner and processing_proof and row["state"] in {'received', 'processing'}
                     and bool(row["lease_owner"]) and (row["lease_until"] or 0) < time.time())
            if row["lease_owner"] != owner and not adopt and not (processing_proof and not row["lease_owner"]
                                                    and (self._data(row)[0].get('ui_receipt') or {}).get('source') == 'manual'):
                # 0.15.15: uma tarefa ligada à mão (manual_link) não tem dono; a extensão só pode trazer a prova
                # de processamento do MESMO vídeo (as regras de processing_verified continuam a aplicar-se).
                raise ValueError("Esta ligação não é dona da tarefa; é necessária revisão.")
            job, state = self._job(row), row["state"]
            evidence=kind in {'upload_received','processing_verified','processing_pending'}
            if not evidence and clean.get('control_revision',0)!=job['control_revision']:
                raise ValueError('Evento de uma autorização antiga; não pode alterar o lote atual.')
            if not evidence and kind!='attempt_started' and clean.get('observation_epoch',0)!=job['observation_epoch']:
                raise ValueError('Evento de uma observação antiga; a leitura foi substituída.')
            if job.get('stop_requested') and not evidence and kind not in {'stopped','review_required'}:
                raise ValueError('O utilizador parou esta tarefa; ações e recuperação não serão retomadas.')
            next_state, video_id, receipt = state, row["video_id"], row["receipt"]
            # 0.15.42: entrega já observada (ui_receipt studio_ui_observed): o rascunho ainda pode ser acabado e
            # observado em received/processing sem a tarefa voltar atrás.
            delivered_hold = state in {'received', 'processing'} and bool(row['attempt']) and observed_receipt(job)
            active = state in {'preparing', 'uploading', 'review'} or delivered_hold
            if kind == "attempt_started":
                if state != "claimed" or row["attempt"] and not job.get('selection_retry_authorized') or job.get('stop_requested'):
                    raise ValueError("A tentativa já foi iniciada.")
                self.check_file(job)
                next_state = "preparing"
                data=json.loads(row['data'])
                data.pop('selection_retry_authorized',None)
                data.pop('review_message',None)
                data.pop('review_reason',None)
                data['processing_seen']=0  # 0.15.42: a contagem é só desta tentativa
                db.execute("UPDATE jobs SET attempt=attempt+1,data=? WHERE id=?", (json_text(data),job_id))
            elif kind=='observation_state':
                status=clean.get('observation_state')
                if not row['attempt'] or status not in {'syncing','healthy','recovering','stale','review','paused'}:
                    raise ValueError('Estado de observação inválido.')
                data=json.loads(row['data']);data['observation_state']=status
                if 'phase' in clean:
                    data.update(observed_phase=clean['phase'],last_status_at=time.time(),
                                observed_privacy=clean.get('privacy'),observed_duration=clean.get('duration_seconds'))
                if status=='healthy':
                    if clean.get('video_id')!=video_id or clean.get('channel_id')!=job['channel_id']:
                        raise ValueError('A observação não pertence ao ID/canal esperado.')
                    data.update(last_observed_at=time.time(),observation_error=None,observation_resolved_at=time.time())
                    data.pop('review_message',None)
                    if clean.get('phase') in PROCESSING_PHASES:
                        # 0.15.38: leituras saudáveis do MESMO ID/canal já em processamento (prova da entrega sem Guardar).
                        # 0.15.42: só contam leituras da linha certa (row_matched) sem «Cancelar» visível.
                        if clean.get('row_matched') is True and clean.get('cancel_available') is False:
                            data['processing_seen']=_int_or_zero(data.get('processing_seen'))+1
                    elif 'phase' in clean:
                        # 0.15.42: uma leitura saudável «a enviar»/outra fase pelo meio repõe a contagem.
                        data['processing_seen']=0
                    if state=='review' and job.get('settings_saved'):
                        # 0.11.7: com recibo/entrega já guardados volta a "processing" (antes ficava preso em "uploading").
                        next_state='processing' if (receipt or job.get('ui_receipt')) else 'uploading'
                else:data['observation_error']=clean.get('message')
                if clean.get('tab_id') is not None:data['observer_tab_id']=clean['tab_id']
                db.execute('UPDATE jobs SET data=? WHERE id=?',(json_text(data),job_id))
            elif kind in {'transfer_stage','file_selected','selection_dispatched'}:
                # Etapas de preparação do Chrome são aceites logo após a reserva, antes de qualquer tentativa;
                # escolher/entregar o ficheiro continua a exigir uma tentativa autorizada.
                started = bool(row['attempt']) and state in {'preparing','uploading','review'}
                # Também numa nova tentativa autorizada (authorize_selection_retry): a Etapa 3/4 chega já reservada,
                # antes do attempt_started, com attempt>=1. Escolher/entregar o ficheiro continua a exigir tentativa.
                fresh_stage = (kind=='transfer_stage' and state=='claimed'
                               and (not row['attempt'] or bool(job.get('selection_retry_authorized'))))
                if job.get('stop_requested') or not (started or fresh_stage):
                    raise ValueError('Não existe uma tentativa autorizada para esta etapa.')
                data=json.loads(row['data'])
                if kind=='file_selected':
                    if clean.get('file_size')!=job['file_size'] or clean.get('filename')!=job['filename']:
                        raise ValueError('O Chrome selecionou outro ficheiro/tamanho.')
                    self.check_file(job)
                    data['file_selected']=True
                    data['stage_label']='preparar metadados'
                elif kind=='selection_dispatched':
                    # Gravado ANTES de entregar o caminho ao seletor: daqui em diante nunca há seleção automática nova.
                    if clean.get('file_size')!=job['file_size'] or clean.get('filename')!=job['filename']:
                        raise ValueError('O Chrome ia selecionar outro ficheiro/tamanho.')
                    data['selection_dispatched']=True
                else:
                    data['stage_label']=clean.get('stage','')
                db.execute('UPDATE jobs SET data=? WHERE id=?',(json_text(data),job_id))
            elif kind in {"settings_applied", "upload_progress"}:
                if not active or not row['attempt']:
                    raise ValueError("Não existe um envio em curso para este progresso.")
                if kind == "settings_applied" and (clean.get("privacy") != job["privacy"] or clean.get('title_matches') is not True or clean.get('description_matches') is not True):
                    raise ValueError("A privacidade observada difere da escolhida.")
                next_state = state if state in {'review','received','processing'} else "uploading"
                if kind == 'settings_applied':
                    data=json.loads(row['data'])
                    data['settings_validated']=True
                    db.execute('UPDATE jobs SET data=? WHERE id=?',(json_text(data),job_id))
                if kind == 'upload_progress':
                    if 'total_bytes' in clean and clean['total_bytes'] != job['file_size']:
                        raise ValueError('O progresso refere-se a outro tamanho de ficheiro.')
                    data = json.loads(row['data'])
                    data['percent'] = max(data.get('percent', 0), clean.get('percent', 0))
                    if 'received_bytes' in clean:
                        data['received_bytes'] = max(data.get('received_bytes',0),clean['received_bytes'])
                    if (VIDEO.fullmatch(str(video_id or '')) and clean.get('video_id') == video_id
                            and clean.get('channel_id') == job['channel_id'] and clean.get('phase') == 'uploading' and 'percent' in clean):
                        data['ui_upload_seen']=True
                        data['ui_percent']=max(data.get('ui_percent',0),clean['percent'])
                        data.update(observation_state='healthy',last_observed_at=time.time(),last_progress_at=time.time(),observation_error=None,observation_resolved_at=time.time())
                    for field in ('eta_seconds','phase'):
                        if field in clean:
                            data[field]=clean[field]
                    db.execute('UPDATE jobs SET data=? WHERE id=?', (json_text(data),job_id))
            elif kind == 'preparation_resumed':
                # 0.11.12: o rascunho autorizado (Retomar lote / tentativa automática) também serve sem file_selected.
                delivered=job.get('file_selected') or job.get('selection_dispatched') and job.get('draft_resume_authorized')
                if (not row['attempt'] or not active or job.get('stop_requested')
                        or not delivered or not VIDEO.fullmatch(str(clean.get('video_id','')))
                        or video_id and clean['video_id']!=video_id or clean.get('channel_id')!=job['channel_id']):
                    raise ValueError('Só retoma os metadados de um ficheiro já confirmado e do mesmo vídeo.')
                self.check_file(job)
                video_id=clean['video_id']
                next_state=state if delivered_hold else 'preparing'
                data=json.loads(row['data'])
                if data.pop('draft_resume_authorized',None):
                    data.pop('review_message',None)
                    db.execute('UPDATE jobs SET data=? WHERE id=?',(json_text(data),job_id))
            elif kind == 'observation_resumed':
                if (not row['attempt'] or not active or job.get('stop_requested')
                        or not job.get('settings_saved') or not (job.get('ui_upload_seen') or job.get('file_selected'))
                        or clean.get('video_id') != video_id or clean.get('channel_id') != job['channel_id']):
                    raise ValueError('Só pode retomar a observação de um vídeo já identificado e guardado.')
                next_state=state if delivered_hold else 'uploading'
            elif kind == 'settings_saved':
                if (not row['attempt'] or not active or not job.get('settings_validated')
                        or not VIDEO.fullmatch(str(clean.get('video_id') or '')) or clean.get('video_id') != video_id or clean.get('privacy') != job['privacy'] or clean.get('save_confirmed') is not True):
                    raise ValueError('Falta a confirmação do Studio para as opções deste vídeo.')
                data=json.loads(row['data'])
                if save_pending(data):
                    # 0.15.42: o rascunho de uma entrega já observada foi guardado: volta a «received» e a
                    # confirmação segue normal (a limpeza continua presa à prova da API/Studio).
                    data.pop('save_pending',None);data.pop('save_pending_message',None)
                    if state in {'preparing','uploading','review'}:
                        next_state='received'
                data['settings_saved']=True
                db.execute('UPDATE jobs SET data=? WHERE id=?',(json_text(data),job_id))
            elif kind == 'ui_delivery_confirmed':
                proof=clean.get('ui_receipt',{})
                if not row['attempt'] or not active or not self.valid_ui_receipt(proof,job,video_id):
                    raise ValueError('Falta a passagem observada de carregamento para processamento do mesmo vídeo.')
                # Esta prova permite avançar a fila, mas não inventa bytes recebidos nem autoriza limpeza.
                self.check_file(job)
                data=json.loads(row['data'])
                data.update(ui_receipt=proof,percent=100,phase=proof['phase'],observed_phase=proof['phase'])
                data.pop('eta_seconds',None)
                db.execute('UPDATE jobs SET data=? WHERE id=?',(json_text(data),job_id))
                next_state='received'
            elif kind == "video_observed":
                if not VIDEO.fullmatch(str(clean.get("video_id", ""))) or state not in {"preparing", "uploading", "received", "processing", "review"} or not row['attempt']:
                    raise ValueError("O ID observado não pertence a um envio ativo.")
                if video_id and video_id != clean["video_id"]:
                    raise ValueError("Foram observados dois IDs diferentes. O lote exige revisão.")
                video_id = clean["video_id"]
            elif kind == "upload_received":
                proof = clean.get("receipt", {})
                if state not in {"preparing", "uploading", "review"} or not row["attempt"] or not self.valid_receipt(proof, job, video_id):
                    raise ValueError("Falta uma resposta final de entrega associada a este ficheiro, canal e vídeo.")
                video_id, receipt, next_state = proof["video_id"], json_text(proof), "received"
            elif kind == "processing_pending":
                if not (receipt or job.get('ui_receipt')) or state not in {"received", "processing", "review"}:
                    raise ValueError("Encontrar uma entrada no Studio não substitui o recibo final do envio.")
                next_state = "processing"
                if clean.get('phase') in {'processing_queued','processing','processing_delayed','complete'}:
                    data=json.loads(row['data'])
                    data['phase']=clean['phase']
                    db.execute('UPDATE jobs SET data=? WHERE id=?',(json_text(data),job_id))
            elif kind == "processing_verified":
                duration = clean.get("duration_seconds")
                # 0.11.7: sem debugger não há recibo de rede. Basta a entrega vista no Studio (ui_receipt)
                # mais UI_VERIFY_READINGS leituras seguidas de «processamento concluído» com duração e privacidade certas.
                ui_proof = (not receipt and bool(job.get('ui_receipt')) and (bool(job.get('settings_saved')) or (job.get('ui_receipt') or {}).get('source')=='manual') and clean.get('proof') == 'studio_ui'
                            and clean.get('confirmations', 0) >= UI_VERIFY_READINGS)
                if ((not receipt and not ui_proof) or state not in {"received", "processing", "review"} or clean.get("video_id") != video_id
                        or clean.get("channel_id") != job["channel_id"] or clean.get("privacy") != job["privacy"]
                        or clean.get("processing_complete") is not True or not isinstance(duration, (int, float))
                        or not math.isfinite(duration) or abs(duration - job["duration_seconds"]) > 2):
                    raise ValueError("A confirmação do processamento ainda não corresponde ao lote completo.")
                if ui_proof:
                    receipt = json_text({'source': 'studio_ui_verified', 'video_id': video_id, 'channel_id': job['channel_id'],
                                         'privacy': job['privacy'], 'duration_seconds': duration,
                                         'confirmations': clean['confirmations'], 'verified_at': now_iso()})
                next_state = "verified"
            elif kind in {"review_required", "stopped"}:
                if state == "verified":
                    raise ValueError("Um lote verificado não volta a um estado de reenvio.")
                next_state = "review"
                data=json.loads(row['data'])
                data['review_message']=clean.get('message') or 'A operação exige revisão.'  # nunca vazia
                data.pop('draft_resume_authorized',None)  # 0.11.12: a tentativa do rascunho terminou (com erro)
                if kind == 'review_required':
                    # Depois de review_message (e com a stage_label atual): o mesmo erro seguido conta para o circuito.
                    sig = _data_review_signature(data)
                    if sig == str(data.get('last_review_sig') or ''):
                        try:
                            data['same_review_count'] = int(data.get('same_review_count') or 0) + 1
                        except (TypeError,ValueError):
                            data['same_review_count'] = 1
                    else:
                        data['last_review_sig'] = sig;data['same_review_count'] = 1
                if clean.get('reason')=='environment_blocked':data['review_reason']='environment_blocked'
                else:data.pop('review_reason',None)
                data.update(observation_state='review',observation_error=data['review_message'])
                if (kind=='review_required' and state in {'preparing','uploading','review'} and not receipt
                        and not data.get('ui_receipt') and observed_delivery(data,video_id)):
                    # 0.15.38: o ficheiro já chegou ao YouTube (o mesmo ID foi visto a carregar e depois a processar);
                    # um Guardar falhado já não prende a fila. A limpeza continua presa à confirmação da API.
                    data['ui_receipt']={'source':'studio_ui_observed','video_id':video_id,'channel_id':job['channel_id'],
                                        'file_size':job['file_size'],'phase':data['observed_phase']}
                    data['save_pending_message']=data.pop('review_message')
                    data.update(save_pending=True,percent=100,phase=data['observed_phase'],observation_state='healthy',observation_error=None)
                    next_state='received'
                db.execute('UPDATE jobs SET data=? WHERE id=?',(json_text(data),job_id))
            if clean.get("channel_id") and clean["channel_id"] != job["channel_id"]:
                raise ValueError("O evento pertence a outro canal.")
            self._event(db, job_id, kind, clean, event_id)
            data=json.loads(self._row(db,job_id)['data']);data['revision']=data.get('revision',0)+1
            db.execute('UPDATE jobs SET data=? WHERE id=?',(json_text(data),job_id))
            db.execute("UPDATE jobs SET state=?,video_id=?,receipt=?,updated_at=?,lease_until=? WHERE id=?",
                       (next_state, video_id, receipt, now_iso(), time.time() + 120, job_id))
            if adopt:
                db.execute("UPDATE jobs SET lease_owner=? WHERE id=?", (owner, job_id))
                self._event(db, job_id, 'lease_adopted', {'reason': 'expired_owner_processing_proof'})
            return self._job(self._row(db, job_id))

    def record_rejection(self, job_id, kind, event_id, reason):
        """Conserva também NACKs de tarefas conhecidas, sem alterar o estado nem repetir a operação recusada."""
        if not re.fullmatch(r'[A-Za-z0-9:_-]{8,100}', str(event_id)):
            return
        identifier = 'rejected:' + event_id
        with self.connection(write=True) as db:
            self._row(db, job_id)
            if not db.execute('SELECT 1 FROM events WHERE event_id=?', (identifier,)).fetchone():
                self._event(db, job_id, 'event_rejected', {'kind': safe_text(kind, 80), 'reason': safe_text(reason)}, identifier)

    def _clean_payload(self, payload):
        """Aceita só campos de diagnóstico conhecidos e nunca cabeçalhos, cookies ou URLs de sessão."""
        allowed = {"message", "reason", "percent", "received_bytes", "total_bytes", "privacy", "channel_id", "video_id",
                   "duration_seconds", "processing_complete", "receipt", "title_matches", "description_matches", "phase", "eta_seconds",
                   "save_confirmed", "ui_receipt", "stage", "filename", "file_size", "control_revision", "observation_epoch", "observation_state", "tab_id",
                   "proof", "confirmations", "row_matched", "cancel_available"}
        if set(payload) - allowed:
            raise ValueError("O evento contém campos não permitidos no relatório.")
        clean = dict(payload)
        for field in ('control_revision','observation_epoch','tab_id'):
            if field in clean and (type(clean[field]) is not int or clean[field]<0):raise ValueError('Revisão/aba inválida.')
        for key in ("message", "reason", "stage", "filename"):
            if key in clean:
                clean[key] = safe_text(clean[key])
        for key in ("percent", "received_bytes", "total_bytes", "duration_seconds"):
            if key in clean and (not isinstance(clean[key], (int, float)) or not math.isfinite(clean[key]) or clean[key] < 0):
                raise ValueError("O progresso contém um valor inválido.")
        if 'eta_seconds' in clean and clean['eta_seconds'] is not None and (type(clean['eta_seconds']) not in (int,float) or not math.isfinite(clean['eta_seconds']) or not 0 <= clean['eta_seconds'] <= 7*86400):
            raise ValueError('O tempo estimado do Studio é inválido.')
        if 'phase' in clean and clean['phase'] not in {'uploading','uploaded','processing_queued','processing','processing_delayed','complete','unknown','failed'}:
            raise ValueError('A fase observada é inválida.')
        if 'proof' in clean and clean['proof'] != 'studio_ui':
            raise ValueError('A prova de processamento é inválida.')
        if 'confirmations' in clean and (type(clean['confirmations']) is not int or not 0 <= clean['confirmations'] <= 1000):
            raise ValueError('O número de leituras do Studio é inválido.')
        for key in ('row_matched', 'cancel_available'):
            if key in clean and type(clean[key]) is not bool:
                raise ValueError('A leitura da linha do Studio é inválida.')
        if 'ui_receipt' in clean and not isinstance(clean['ui_receipt'],dict):
            raise ValueError('A confirmação visual é inválida.')
        if clean.get("percent", 0) > 100 or clean.get("received_bytes", 0) > clean.get("total_bytes", float("inf")):
            raise ValueError("O progresso ultrapassa os limites do vídeo.")
        if "receipt" in clean:
            fields = {"source", "video_id", "channel_id", "file_size", "confirmed_bytes", "session_hash", "request_id", "http_status", "final_status"}
            if not isinstance(clean["receipt"], dict) or set(clean["receipt"]) != fields:
                raise ValueError("O recibo contém campos em falta ou dados privados não permitidos.")
        json_text(clean)
        return clean

    @staticmethod
    def valid_ui_receipt(proof,job,video_id):
        """Aceita transição observada ou disponibilidade do ID já reservado, sem transformar UI em prova de bytes para apagar."""
        fields={'source','video_id','channel_id','file_size','previous_percent','phase','cancel_available','observations'}
        common=(VIDEO.fullmatch(str(video_id or '')) and proof.get('video_id')==video_id and proof.get('channel_id')==job['channel_id']
                and proof.get('file_size')==job['file_size'] and proof.get('cancel_available') is False
                and type(proof.get('observations')) is int and proof['observations']>=2)
        if not common:return False
        previous=proof.get('previous_percent')
        valid_previous=type(previous) in (int,float) and math.isfinite(previous) and 0<=previous<=100
        # 0.15.38: a passagem observada carregamento→processamento basta para a entrega, mesmo sem Guardar
        # (a fila avança; a limpeza continua presa à confirmação da API com privacidade e tamanho iguais).
        if proof.get('source')=='studio_ui_transition':
            return (set(proof)==fields and job.get('ui_upload_seen') and valid_previous
                    and proof.get('phase') in {'processing_queued','processing','processing_delayed','complete'})
        duration,span=proof.get('duration_seconds'),proof.get('span_ms')
        return (proof.get('source')=='studio_ui_available' and job.get('settings_saved') and set(proof)==fields|{'privacy','duration_seconds','availability_label','span_ms'}
                and job.get('file_selected') is True and job.get('settings_validated') is True
                and proof.get('phase')=='complete' and proof.get('privacy')==job['privacy']
                and proof.get('availability_label') in {'uploaded','published'} and (previous is None or valid_previous)
                and type(duration) in (int,float) and math.isfinite(duration) and duration>0 and abs(duration-job['duration_seconds'])<=2
                and type(span) in (int,float) and math.isfinite(span) and 1000<=span<=30000)

    @staticmethod
    def valid_receipt(proof, job, video_id=None):
        """Exige um recibo final ligado à sessão observada, sem confundir ID ou 100% visual com entrega."""
        return (proof.get("source") == "chrome_debugger" and VIDEO.fullmatch(str(proof.get("video_id", "")))
                and (not video_id or video_id == proof["video_id"]) and proof.get("channel_id") == job["channel_id"]
                and proof.get("file_size") == job["file_size"] and proof.get("confirmed_bytes") == job["file_size"]
                and re.fullmatch(r"[a-f0-9]{64}", str(proof.get("session_hash", "")))
                and re.fullmatch(r"[A-Za-z0-9_.:-]{1,100}", str(proof.get("request_id", "")))
                and isinstance(proof.get("http_status"), int) and 200 <= proof["http_status"] < 300
                and proof.get("final_status") == "final")

    def events(self, job_id=None, limit=100):
        """Consulta um número limitado de eventos para o painel, incluindo o rasto de decisões."""
        limit = min(500, max(1, int(limit)))
        with self.connection() as db:
            rows = db.execute("SELECT * FROM events WHERE (? IS NULL OR job_id=?) ORDER BY seq DESC LIMIT ?",
                              (job_id, job_id, limit)).fetchall()
            # 0.11.7: um evento ilegível não impede o painel de mostrar os outros.
            return [dict(row, data=meta_json(row["data"], None)) for row in rows]

    def export(self, job_id):
        """Guarda o relatório completo apenas na pasta própria, sem aceitar destinos arbitrários da extensão."""
        with self.connection() as db:
            job = self._job(self._row(db, job_id))
            rows = db.execute("SELECT * FROM events WHERE job_id=? ORDER BY seq", (job_id,)).fetchall()
            report = {"schema_version": 1, "prototype_version": VERSION, "exported_at": now_iso(), "job": job,
                      "events": [dict(row, data=json.loads(row["data"])) for row in rows]}
        folder = self.folder / "reports"
        folder.mkdir(exist_ok=True)
        target = folder / (job["id"] + ".json")
        temporary = target.with_suffix(".tmp")
        with temporary.open("w", encoding="utf-8") as stream:
            stream.write(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, target)
        return str(target)
