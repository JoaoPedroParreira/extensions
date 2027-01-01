"""Comandos de teste/integração futura, sem importar ou iniciar a app atual."""
import argparse
import json
from pathlib import Path
import sys

if __package__ in {None, ""}:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
if __package__ in {None, ''}:
    from bridge.store import Store
else:
    from .store import Store


def main(argv=None):
    """Cria tarefas locais ou exporta relatórios; nunca inicia um upload ou um merge sozinho."""
    parser = argparse.ArgumentParser(description="Video Studio · fila isolada da extensão")
    parser.add_argument("--data-dir", help="Pasta exclusiva deste protótipo; nunca aponta para os JSON da app atual")
    sub = parser.add_subparsers(dest="command", required=True)
    enqueue = sub.add_parser("enqueue", help="Adicionar um vídeo já criado à fila, sem o enviar")
    enqueue.add_argument("--file", required=True)
    enqueue.add_argument("--channel", required=True, help="ID UC... do canal esperado")
    enqueue.add_argument("--title", required=True)
    enqueue.add_argument("--description", default="")
    enqueue.add_argument("--privacy", choices=["private", "unlisted", "public"], default="unlisted")
    enqueue.add_argument("--duration", type=float, required=True, help="Duração real, em segundos, já validada pela app")
    enqueue.add_argument("--max-gb", type=float)
    enqueue.add_argument("--job-id")
    enqueue.add_argument("--allow-publish", action="store_true", help="Autorizar Guardar/Publicar automaticamente após as verificações; por defeito exige revisão no Studio")
    sub.add_parser("list")
    events = sub.add_parser("events")
    events.add_argument("--job-id")
    export = sub.add_parser("export")
    export.add_argument("job_id")
    args = parser.parse_args(argv)
    store = Store(args.data_dir)
    if args.command == "enqueue":
        result = store.enqueue(args.file, args.channel, args.title, args.description, args.privacy,
                               args.duration, args.max_gb, args.allow_publish, args.job_id)
    elif args.command == "list":
        result = store.list_jobs()
    elif args.command == "events":
        result = store.events(args.job_id)
    else:
        result = {"report": store.export(args.job_id)}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        raise SystemExit(main())
    except (OSError, ValueError) as error:
        sys.stderr.write(str(error) + "\n")
        raise SystemExit(1)
