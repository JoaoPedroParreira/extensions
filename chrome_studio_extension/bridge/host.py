"""Host Native Messaging: só liga a extensão identificada à fila isolada deste projeto."""
import base64
import hashlib
import json
import os
from pathlib import Path
import struct
import time
import sys
import uuid
import re
import sqlite3
sys.path.insert(0,str(Path(__file__).resolve().parents[2]))
from studio_power import WorkAwake

if __package__ in {None, ""}:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

if __package__ in {None, ''}:
    from bridge.store import PROJECT, Store, VERSION, safe_text, is_locked
else:
    from .store import PROJECT, Store, VERSION, safe_text, is_locked

HOST_NAME = "pt.videostudio.chrome_bridge_lab"
MAX_MESSAGE = 512 * 1024


def extension_id():
    """Deriva a identidade estável da chave pública do manifesto, sem guardar uma chave privada."""
    manifest = json.loads((PROJECT / "extension" / "manifest.json").read_text(encoding="utf-8"))
    digest = hashlib.sha256(base64.b64decode(manifest["key"], validate=True)).hexdigest()[:32]
    return "".join(chr(ord("a") + int(character, 16)) for character in digest)


def expected_extension_version():
    """Versão da extensão que acompanha esta app (para a extensão se atualizar sozinha)."""
    try:
        return str(json.loads((PROJECT / "extension" / "manifest.json").read_text(encoding="utf-8")).get("version") or "")
    except (OSError, ValueError):
        return ""


def version_older(version, than):
    """Compara "0.11.2" com "0.11.3" número a número (partes em falta contam como 0)."""
    def parts(text):
        return [int(part) if part.strip().isdigit() else 0 for part in str(text).split('.')]
    a, b = parts(version), parts(than)
    size = max(len(a), len(b))
    return a + [0] * (size - len(a)) < b + [0] * (size - len(b))


def upload_start_blocker(extension, expected, memory=None):
    """Porque é que a extensão ainda não pode começar um envio novo (versão antiga ou pouca memória), ou None."""
    if extension and expected and version_older(extension, expected):
        return (f'Esta extensão é a {extension} e a app traz a {expected}: o envio só começa depois de ela se atualizar '
                '(se não mudar num minuto, recarrega-a em chrome://extensions). Nenhum envio foi iniciado.')
    if memory is None:
        try:
            from studio_safety import memory_status
            memory = memory_status()
        except Exception:
            memory = (None, None)
    available, total = memory
    if available is not None and total:
        floor = min(2 * 1024**3, total * 15 // 100)
        if available < floor:
            gb = 1024**3
            return (f'Pouca memória: {available / gb:.1f} GB disponíveis de {total / gb:.1f} GB (são precisos {floor / gb:.1f} GB). '
                    'Fecha programas pesados, por exemplo uma máquina virtual; o envio começa sozinho. Nenhum envio foi iniciado.')
    return None


def read_exact(stream, length):
    """Lê também pipes que entreguem um frame dividido em várias leituras."""
    pieces = []
    while length:
        chunk = stream.read(length)
        if not chunk:
            raise EOFError("Mensagem Native Messaging incompleta.")
        pieces.append(chunk)
        length -= len(chunk)
    return b"".join(pieces)


def read_message(stream):
    """Valida o comprimento antes de reservar memória e só aceita mensagens JSON objeto."""
    first = stream.read(4)
    if not first:
        return None
    if len(first) < 4:
        first += read_exact(stream, 4 - len(first))
    length = struct.unpack("<I", first)[0]
    if not 0 < length <= MAX_MESSAGE:
        raise ValueError("Mensagem demasiado grande ou vazia.")
    message = json.loads(read_exact(stream, length).decode("utf-8"))
    if not isinstance(message, dict):
        raise ValueError("O pedido deve ser um objeto JSON.")
    return message


def write_message(stream, value):
    """Reserva stdout exclusivamente ao protocolo binário, sem misturar mensagens de diagnóstico."""
    encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    if len(encoded) > MAX_MESSAGE:
        raise ValueError("A resposta excede o limite local do protocolo.")
    stream.write(struct.pack("<I", len(encoded)))
    stream.write(encoded)
    stream.flush()


class Host:
    """Só expõe comandos relativos à fila e aos relatórios; não aceita comandos de shell nem eliminação."""
    def __init__(self, store):
        """Dá a cada ligação uma identidade própria para impedir dois separadores de assumir o mesmo lote."""
        self.store = store
        self.owner = uuid.uuid4().hex
        self.ready = False
        self.compatible = False

    def _beat(self, force=False):
        """Sinal de vida da extensão (no máximo 1 escrita a cada 15 s), para o diagnóstico da app."""
        now = time.time()
        if not force and now - getattr(self, 'last_beat', 0) < 15:
            return
        self.last_beat = now
        try:
            self.store.extension_heartbeat(getattr(self, 'extension_version', ''), VERSION)
        except Exception:
            pass  # o sinal de vida nunca pode impedir um comando

    def handle(self, message):
        """Exige handshake e versão compatível antes de divulgar caminhos ou permitir uma tentativa."""
        request_id = message.get("id")
        if not isinstance(request_id, str) or not 1 <= len(request_id) <= 100:
            raise ValueError("O pedido precisa de um ID curto.")
        command, args = message.get("command"), message.get("args", {})
        if not isinstance(args, dict):
            raise ValueError("Os argumentos devem ser um objeto.")
        # 0.11.7: identificadores têm de ser texto (uma lista/objeto dava um erro SQLite "repetível" que bloqueava a fila).
        for key in ('job_id', 'check_id', 'event_id', 'kind', 'request_id'):
            if key in args and args[key] is not None and not isinstance(args[key], str):
                raise ValueError(f'O campo {key} do pedido tem de ser texto.')
        if command == "hello":
            if args.get("protocol") != 1:
                raise ValueError("Versão do protocolo incompatível.")
            if not re.fullmatch(r"[a-f0-9]{32}", str(args.get("client_id", ""))):
                raise ValueError("Falta a identidade local desta instalação da extensão.")
            self.owner = args["client_id"]
            self.ready = True
            self.compatible = args.get('client_version')==VERSION
            self.store.runtime_event('bridge_connected',{'version':VERSION})
            self.extension_version = str(args.get('extension_version') or '')[:20]
            self._beat(force=True)
            return {"protocol": 1, "version": VERSION, "name": "Video Studio · ponte isolada",
                    "owner": self.owner, "data_dir": str(self.store.folder),
                    "write_compatible":self.compatible,"required_client_version":VERSION,
                    "extension_expected": expected_extension_version(),
                    "capabilities": ["local_queue", "durable_events", "no_video_deletion", "explicit_upload_start", "observation_fencing",
                                     "error_journal"]}
        if not self.ready:
            raise ValueError("É necessário estabelecer a ligação antes de executar comandos.")
        self._beat()
        # Uma extensão antiga pode consultar o estado e entregar um recibo forte já obtido,
        # mas não pode iniciar ações sem conhecer as gerações de controlo desta versão.
        if not self.compatible and command in {'claim','observer_claim','heartbeat','workspace_opened','report','presence_result'}:
            if command!='report' or args.get('kind') not in {'upload_received','processing_verified','processing_pending'}:
                raise ValueError('Recarrega a extensão Video Studio atualizada depois de terminar o carregamento em curso. Nenhum envio foi repetido.')
        if command == 'extension_errors':
            # 0.11.7: erros/ocorrências da extensão para a página «Erros» da app (só diagnóstico; nunca muda um lote).
            return {'accepted': self.store.record_extension_errors(args.get('errors'))}
        if command == "list_jobs":
            # O painel não precisa de repetir descrições de 5 KB e caminhos em cada atualização.
            return {"jobs": [{key: value for key, value in job.items() if key not in {'description', 'filepath'}}
                             for job in self.store.list_jobs()]}
        if command == "history_snapshot":
            return self.store.history_snapshot()
        if command == "list_merges":
            return {"merges": self.store.list_merges(args.get("limit", 5000))}
        if command == "get_job":
            return {"job": self.store.get(args.get("job_id"))}
        if command == 'presence_checks':
            return {'checks':self.store.presence_checks()}
        if command == 'presence_result':
            return {'result':self.store.presence_result(args.get('check_id'),args.get('result'))}
        if command == 'browser_observed':
            state = self.store.browser_state(args.get('channel_id'), args.get('channel_name'))
            # Usa a conta com sessão iniciada no Chrome para lotes que ainda não começaram.
            if args.get('channel_id'):
                self.store.retarget_queued(args.get('channel_id'))
            return state
        if command == 'workspace_request':
            return {'request':self.store.workspace_request()}
        if command == 'workspace_opened':
            identifier=args.get('request_id')
            if not re.fullmatch(r'[a-f0-9]{32}',str(identifier)):
                raise ValueError('Identificador do pedido de grupo inválido.')
            return {'request':self.store.workspace_request(identifier)}
        if command == "claim":
            # 0.15.4: não começa um envio com uma extensão desatualizada nem com pouca memória livre.
            blocker = upload_start_blocker(getattr(self, 'extension_version', ''), expected_extension_version())
            if blocker:
                raise ValueError(blocker)
            return {"job": self.store.claim(args.get("job_id"), self.owner, args.get("channel_id"))}
        if command == "heartbeat":
            return self.store.heartbeat(args.get("job_id"), self.owner,args.get('control_revision'),args.get('observation_epoch'))
        if command == 'observer_claim':
            return {'job':self.store.observer_claim(args.get('job_id'),self.owner,args.get('control_revision'))}
        if command == "report":
            return {"job": self.store.report(args.get("job_id"), self.owner, args.get("kind"), args.get("payload"), args.get("event_id"))}
        if command == "events":
            return {"events": self.store.events(args.get("job_id"), args.get("limit", 60))}
        if command == "export_report":
            return {"path": self.store.export(args.get("job_id"))}
        raise ValueError("Este comando não é permitido pela ponte local.")


def main(argv=None, stdin=None, stdout=None):
    """Aceita apenas a origem autorizada do Chrome; os testes usam pipes e dados próprios."""
    argv = list(sys.argv[1:] if argv is None else argv)
    expected = "chrome-extension://" + extension_id() + "/"
    if not argv or argv[0] != expected:
        sys.stderr.write("Origem Native Messaging não autorizada.\n")
        return 2
    if os.name == "nt" and stdin is None:
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    source, destination = stdin or sys.stdin.buffer, stdout or sys.stdout.buffer
    data_dir = os.environ.get("VIDEO_STUDIO_BRIDGE_DATA") or None
    try:
        store = Store(data_dir)
    except Exception as error:
        # 0.11.7: base danificada/inacessível: antes a ponte fechava com um traceback e o Chrome só via
        # "Native host has exited". Agora responde a cada pedido com o motivo (sem tocar na base nem repetir envios).
        sys.stderr.write(safe_text(f'{type(error).__name__}: {error}', 1000) + '\n')
        return serve_unavailable(source, destination, unavailable_message(error))
    host = Host(store)
    with WorkAwake(lambda:host.ready and host.store.runtime_active(),host.store.runtime_event) as guard:
        return serve(host,source,destination,guard)


def retryable_error(error):
    """0.11.7: só falhas transitórias se repetem; ficheiro inexistente/sem permissão é definitivo (não bloqueia a fila)."""
    return isinstance(error, OSError) and not isinstance(error, (FileNotFoundError, PermissionError, NotADirectoryError, IsADirectoryError))


def note_bridge_error(store, message, error, command=None):
    """Regista uma falha inesperada da ponte no registo de erros lido pela app (melhor esforço, deduplicado por texto)."""
    detail = f'{type(error).__name__}: {error}' + (f' (comando {command})' if command else '')
    sys.stderr.write(safe_text(detail, 1000) + '\n')
    try:
        identifier = hashlib.sha256(f'ponte|{message}|{type(error).__name__}'.encode()).hexdigest()[:32]
        previous = {item.get('id'): item for item in store.extension_errors()}.get(identifier)
        stamp = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
        store.record_extension_errors([{'id': identifier, 'at': (previous or {}).get('at') or stamp, 'last_at': stamp,
                                        'count': (previous or {}).get('count', 0) + 1, 'level': 'error', 'flow': 'ponte',
                                        'step': command, 'message': message, 'detail': detail}], source='ponte')
    except Exception:
        pass  # sem base utilizável fica só o stderr (o Chrome guarda-o); a app vê a base indisponível por si


def safe_write(destination, response):
    """Uma resposta grande demais vira um erro curto em vez de fechar a ponte."""
    try:
        write_message(destination, response)
    except ValueError:
        write_message(destination, {"id": response.get("id"), "ok": False, "retryable": False,
                                    "error": "A resposta excede o limite local do protocolo."})


def serve(host, source, destination, guard):
    """Processa frames enquanto a vigia protege apenas o trabalho real desta ligação."""
    while True:
        try:
            message = read_message(source)
            if message is None:
                return 0
        except (ValueError, EOFError, UnicodeError):
            # Um frame corrompido não pode ser ressincronizado com segurança.
            return 3
        try:
            result = host.handle(message)
            response = {"id": message.get("id"), "ok": True, "result": result}
        except (ValueError, OSError, TypeError, KeyError) as error:
            response = {"id": message.get("id"), "ok": False, "retryable": retryable_error(error), "error": safe_text(error, 700)}
            if not response['retryable'] and message.get('command') == 'report' and isinstance(message.get('args'), dict):
                args = message['args']
                try:
                    host.store.record_rejection(args.get('job_id'), args.get('kind'), args.get('event_id'), error)
                except (ValueError, KeyError):
                    pass  # Sem tarefa conhecida não existe uma operação autorizada a registar nessa fila.
                except Exception:
                    response.update(retryable=True, error='Não foi possível guardar a recusa no relatório. A operação continua bloqueada.')
        except sqlite3.OperationalError as error:
            # Base ocupada por outro processo mesmo depois das repetições: transitório, a extensão volta a tentar.
            missing = not host.store.database.exists()
            response = {"id": message.get("id"), "ok": False, "retryable": True,
                        "error": ("A fila local está ocupada por outro processo; volta a tentar dentro de instantes. Nenhum envio foi repetido."
                                  if is_locked(error) else safe_text(error, 300) if missing
                                  else "Falha na gravação local. A operação foi interrompida; conserva o vídeo.")}
            if not is_locked(error) and not missing:
                note_bridge_error(host.store, 'Falha inesperada na base de dados da ponte.', error, message.get('command'))
        except sqlite3.DatabaseError as error:
            if not re.search(r'not a database|malformed|corrupt', str(error), re.I):
                response = {"id": message.get("id"), "ok": False, "retryable": False, "error": "A ponte recusou dados inválidos na base local. Nenhum envio foi repetido."}
                note_bridge_error(host.store, 'A base local recusou uma gravação.', error, message.get('command'))
                safe_write(destination, response)
                guard.refresh()
                continue
            # Base danificada: não é transitória (repetir só bloqueava a fila de saída da extensão).
            response = {"id": message.get("id"), "ok": False, "retryable": False,
                        "error": "A base de dados da fila local está danificada. Nenhum envio foi repetido; abre a app para a reparar."}
            note_bridge_error(host.store, 'A base de dados da fila local está danificada.', error, message.get('command'))
        except Exception as error:
            response = {"id": message.get("id"), "ok": False, "retryable": True, "error": "Falha na gravação local. A operação foi interrompida; conserva o vídeo."}
            note_bridge_error(host.store, 'Falha inesperada na ponte local.', error, message.get('command'))
        safe_write(destination, response)
        guard.refresh()


def unavailable_message(error):
    """Explica em português porque é que a fila local não abriu."""
    text = str(error).lower()
    if isinstance(error, sqlite3.DatabaseError) and ('not a database' in text or 'malformed' in text or 'corrupt' in text):
        reason = 'A base de dados da fila local está danificada'
    elif is_locked(error):
        reason = 'A base de dados da fila local está bloqueada por outro processo'
    else:
        reason = 'A fila local não abriu'
    return (f'{reason} ({safe_text(type(error).__name__ + ": " + str(error), 200)}). Nenhum envio foi feito nem repetido; '
            'fecha o Chrome e abre a app para a reparar.')


def serve_unavailable(source, destination, reason):
    """Responde a todos os pedidos com o motivo, sem nunca aceitar um comando."""
    while True:
        try:
            message = read_message(source)
            if message is None:
                return 4
        except (ValueError, EOFError, UnicodeError):
            return 3
        safe_write(destination, {"id": message.get("id"), "ok": False, "retryable": False, "unavailable": True, "error": reason})


if __name__ == "__main__":
    raise SystemExit(main())
