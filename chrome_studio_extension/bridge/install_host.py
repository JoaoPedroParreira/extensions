"""Prepara o host; só regista a chave própria do Chrome com --register explícito."""
import argparse
import json
import os
from pathlib import Path
import sys

if __package__ in {None, ""}:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
if __package__ in {None, ''}:
    from bridge.host import HOST_NAME, extension_id
    from bridge.store import PROJECT
else:
    from .host import HOST_NAME, extension_id
    from .store import PROJECT


def prepare():
    """Gera ficheiros de instalação dentro do projeto, sem alterar o registo nem abrir o navegador."""
    if os.name != "nt":
        raise ValueError("Este instalador do protótipo destina-se ao Windows.")
    folder = PROJECT / "installation"
    folder.mkdir(exist_ok=True)
    launcher = folder / "native_host.cmd"
    python = Path(sys.executable).resolve()
    if python.name.lower() == 'pythonw.exe':
        python = python.with_name('python.exe')
    if not python.is_file():
        raise FileNotFoundError('O Python com entrada/saída de consola não está disponível para a ponte.')
    if any(character in str(PROJECT) + str(python) for character in '%!\r\n"'):
        raise ValueError("O caminho contém caracteres incompatíveis com o lançador CMD.")
    launcher.write_text('@echo off\nchcp 65001 >nul\nset PYTHONUTF8=1\nset PYTHONDONTWRITEBYTECODE=1\n'
                        + f'"{python}" -u "{PROJECT / "bridge" / "host.py"}" %*\n', encoding="utf-8", newline="\r\n")
    manifest = {"name": HOST_NAME, "description": "Video Studio · ponte local isolada para Chrome",
                "path": str(launcher), "type": "stdio", "allowed_origins": ["chrome-extension://" + extension_id() + "/"]}
    target = folder / (HOST_NAME + ".json")
    target.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return target


def register():
    """Repara o registo próprio nos dois modos do Windows, sem instalar extensões ou abrir uploads."""
    import winreg
    target = prepare()
    key = 'Software\\Google\\Chrome\\NativeMessagingHosts\\' + HOST_NAME
    views = [winreg.KEY_WOW64_32KEY, winreg.KEY_WOW64_64KEY]
    # Primeiro valida ambas as vistas; nunca substitui outra instalação que esteja funcional.
    for view in views:
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key, 0, winreg.KEY_READ | view) as registry:
                current = winreg.QueryValue(registry, None)
                if current and Path(current).resolve() != target.resolve() and Path(current).exists():
                    raise ValueError('Existe outra instalação desta ponte. O registo não foi substituído.')
        except FileNotFoundError:
            pass
    for view in views:
        with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, key, 0, winreg.KEY_WRITE | view) as registry:
            winreg.SetValueEx(registry, '', 0, winreg.REG_SZ, str(target))
    return {'extension_id': extension_id(), 'manifest': str(target), 'registered': True}


def main(argv=None):
    """A instalação e remoção são opt-in e afetam apenas a chave exclusiva deste protótipo, no utilizador atual."""
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--register", action="store_true", help="Registar o host no Chrome do utilizador atual")
    group.add_argument("--unregister", action="store_true", help="Remover só o registo deste projeto, conservando os dados")
    args = parser.parse_args(argv)
    if os.name != "nt":
        raise ValueError("Este instalador requer Windows.")
    target = PROJECT / "installation" / (HOST_NAME + ".json")
    key = "Software\\Google\\Chrome\\NativeMessagingHosts\\" + HOST_NAME
    if args.unregister:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as registry:
            current = winreg.QueryValue(registry, None)
        if Path(current).resolve() != target.resolve():
            raise ValueError("A chave aponta para outra instalação. Não foi removida.")
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, key)
        print("Registo desta ponte removido. Dados e vídeos conservados.")
        return 0
    target = prepare()
    if args.register:
        register()
    print(json.dumps({"extension_id": extension_id(), "manifest": str(target), "registered": bool(args.register)}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
