"""Package only deployment sources; never include local notes, credentials or build caches."""
from datetime import datetime
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

project = Path(__file__).resolve().parent.parent
files = [project / '.dockerignore', project / 'relay/README.md']
files.extend(project / 'pc/scripts' / name for name in ('start-receiver.cmd', 'start-bridge.cmd'))
for source in ('pc/src', 'relay/src'):
    files.extend(p for p in (project / source).rglob('*') if p.is_file())
for name in ('Dockerfile', 'compose.yaml', 'Caddyfile', '.env.example'):
    files.append(project / 'relay/deploy' / name)
output = project / 'dist' / ('notedrop-relay-' + datetime.now().strftime('%Y%m%d-%H%M%S') + '.zip')
output.parent.mkdir(exist_ok=True)
with ZipFile(output, 'x', compression=ZIP_DEFLATED) as archive:
    for source in sorted(files):
        archive.write(source, str(source.relative_to(project)).replace('\\', '/'))
with ZipFile(output) as archive:
    if archive.testzip() is not None:
        raise RuntimeError('Archive verification failed')
print(output)
print(f'{len(files)} files, {output.stat().st_size} bytes; no data or credentials included')
