"""Build a self-contained release below 70,000,000 bytes. Python 3.10+, Pillow."""
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import os
import subprocess
from PIL import Image
from compact_glb import compact_models

PROJECT = Path(__file__).resolve().parents[1]
OUT = PROJECT / 'dist-compact'
LIMIT = 70_000_000


def stone(path):
    # Keep the near-road colour / normal maps at 2048. Only the secondary
    # roughness layer can tolerate a lower spatial resolution in reflections.
    rough = path.stem == 'bluestone_roughness'
    with Image.open(path) as im:
        if im.mode != 'RGB':
            raise ValueError(f'Unexpected stone texture format in {path}')
        if rough:
            im = im.resize((1536, 1536), Image.Resampling.LANCZOS)
        encoded = BytesIO()
        im.save(encoded, 'WEBP', quality=86 if rough else 88, method=5)
    if encoded.tell() < path.stat().st_size:
        path.write_bytes(encoded.getvalue())


def package():
    root = OUT.resolve()
    if root != OUT or not (root / 'index.html').is_file():
        raise ValueError('Build dist-compact in the game directory first')
    raw = sum(f.stat().st_size for f in root.rglob('*') if f.is_file())
    models = compact_models(root)
    layers = [root / 'assets/env' / ('bluestone_' + s + '.webp') for s in ('roughness', 'normal')]
    layers.extend((root / 'engine').glob('stone-*.webp'))
    if len(layers) != 4:
        raise ValueError('Incorrect stone texture count')
    with ThreadPoolExecutor(max_workers=4) as workers:
        list(workers.map(stone, layers))
    files = [f for f in root.rglob('*') if f.is_file()]
    size = sum(f.stat().st_size for f in files)
    print(f'{raw:,} B before texture packing, {models:,} B models and shared textures')
    print(f'Compact site: {len(files)} files, {size:,} bytes unzipped ({size/1e6:.2f} MB)')
    if size >= LIMIT:
        raise SystemExit('Compact site must be below 70,000,000 bytes')


def portable():
    dest = PROJECT / 'CyberBike-compact.zip'
    folder = PROJECT.parent
    # Keep the portable server on its own loopback port, separate from the HD build.
    server = (folder / 'serve_integrated.py').read_text(encoding='utf-8').replace('18780', '18782')
    with ZipFile(dest, 'w', compression=ZIP_DEFLATED, compresslevel=6) as z:
        z.writestr('CyberBike/serve_integrated.py', server)
        z.write(folder / '启动_长安夜雨_完整整合版.cmd', 'CyberBike/启动_长安夜雨_轻量版.cmd')
        if (folder / 'LICENSE').is_file():
            z.write(folder / 'LICENSE', 'CyberBike/LICENSE')
        for f in sorted(OUT.rglob('*')):
            if f.is_file():
                z.write(f, 'CyberBike/web_race/dist/' + f.relative_to(OUT).as_posix())
    with ZipFile(dest) as z:
        size = sum(item.file_size for item in z.infolist())
        if z.testzip() or max(size, dest.stat().st_size) >= LIMIT:
            raise SystemExit('Invalid portable archive or size limit exceeded')
        print(f'{dest.name}: {dest.stat().st_size:,} bytes, {size:,} bytes unpacked')


if __name__ == '__main__':
    if OUT.resolve() != OUT:
        raise SystemExit('dist-compact must not be a link')
    subprocess.run(['npm.cmd' if os.name == 'nt' else 'npm', 'run', 'build', '--',
                    '--mode', 'compact', '--outDir', OUT.name], cwd=PROJECT, check=True)
    package()
    portable()
