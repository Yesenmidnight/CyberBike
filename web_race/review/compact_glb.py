"""Pack embedded model textures in a disposable Vite release (Pillow + libwebp).

Keep full-resolution rider colours, player motorcycles and emissive signage.
Only identical source textures are shared. Geometry, rigs and animation streams
are copied byte for byte, including Draco and meshopt-compressed streams.
"""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import struct

from PIL import Image


def _load(path):
    raw = path.read_bytes()
    magic, version, length, n, kind = struct.unpack_from('<4sIII4s', raw)
    size, chunk = struct.unpack_from('<I4s', raw, 20 + n)
    if (magic, version, kind, chunk) != (b'glTF', 2, b'JSON', b'BIN\0') or length != len(raw) or 28 + n + size != length:
        raise ValueError(f'Expected a two-chunk GLB 2.0 in {path}')
    return json.loads(raw[20:20 + n]), raw[28 + n:]


def _glb(doc, buf):
    doc['buffers'][0]['byteLength'] = len(buf)
    metadata = json.dumps(doc, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    metadata += b' ' * (-len(metadata) % 4)
    header = struct.pack('<4sIII4s', b'glTF', 2, 28 + len(metadata) + len(buf), len(metadata), b'JSON')
    return header + metadata + struct.pack('<I4s', len(buf), b'BIN\0') + buf


def _encode(job):
    model, name, source = job
    channel = name.rsplit('_', 1)[-1]
    if model.parent.name == 'world':
        near = model.name.startswith('AV2_')
        settings = {'normal': (1024, 84), 'orm': (768 if near else 1024, 80)}
        if not near:
            settings['base'] = (1280, 84)
    elif 'rivals' in model.parts:
        # Preserve the 1024² layout of the live atlas and the original visor colour.
        settings = {'Normal': (1024, 89), 'CoatRoughMetal': (1024, 87)}
    else:
        return source
    if channel not in settings:
        return source
    limit, quality = settings[channel]
    with Image.open(BytesIO(source)) as image:
        if image.mode != 'RGB':
            return source
        image.thumbnail((limit, limit), Image.Resampling.LANCZOS)
        out = BytesIO()
        image.save(out, format='WEBP', quality=quality, method=4)
        return out.getvalue() if out.tell() < len(source) else source


def _slice(view, binary):
    offset = view.get('byteOffset', 0)
    return binary[offset:offset + view['byteLength']]


def _remap_views(obj, indices):
    # Includes accessors, sparse accessors and KHR_draco_mesh_compression.
    if isinstance(obj, list):
        for val in obj:
            _remap_views(val, indices)
    elif isinstance(obj, dict):
        for key, val in obj.items():
            if key == 'bufferView':
                obj[key] = indices[val]
            elif key != 'extras':
                _remap_views(val, indices)


def _repack(doc, binary, replacements):
    buf = bytearray()
    retained, indices = [], {}

    def append(view, data):
        view['byteOffset'] = len(buf)
        view['byteLength'] = len(data)
        buf.extend(data)
        buf.extend(b'\0' * (-len(buf) % 4))

    for i, view in enumerate(doc['bufferViews']):
        if i in replacements and replacements[i] is None:
            continue  # An image now loaded by relative URL.
        indices[i] = len(retained)
        retained.append(view)
        if view['buffer'] == 0:
            append(view, replacements[i] if i in replacements else _slice(view, binary))
        # Meshopt fallback views are offsets in a virtual decoded buffer.
        # Their *extension* points at the actual stream inside the BIN chunk.
        meshopt = view.get('extensions', {}).get('EXT_meshopt_compression')
        if meshopt and meshopt['buffer'] == 0:
            append(meshopt, _slice(meshopt, binary))
    doc['bufferViews'] = retained
    _remap_views(doc, indices)
    return _glb(doc, buf)


def compact_models(root: Path) -> int:
    """Rewrite only a release copy. Return GLB + new shared image byte count."""
    root = Path(root).resolve()
    project = Path(__file__).resolve().parents[1]
    if root in {project / name for name in ('public', 'src', 'dist')}:
        raise ValueError('Build the compact version in a separate output directory')
    assets = root / 'assets'
    shared = assets / 'shared'
    paths = sorted(assets.rglob('*.glb'))
    if not paths or shared.exists():
        raise ValueError('Expected a fresh release copy under assets/')
    jobs, models, counts = {}, {}, Counter()
    for path in paths:
        doc, binary = _load(path)
        embedded = []
        for image in doc.get('images', []):
            if 'bufferView' not in image or image['mimeType'] != 'image/webp':
                continue
            view = doc['bufferViews'][image['bufferView']]
            if view['buffer'] != 0:
                raise ValueError(f'External image buffer in {path}')
            source = _slice(view, binary)
            digest = sha256(source).digest()
            counts[digest] += 1
            jobs.setdefault(digest, (path, image.get('name', ''), source))
            embedded.append((image, digest))
        if embedded:
            models[path] = (doc, binary, embedded)

    with ThreadPoolExecutor(max_workers=8) as pool:
        packed = dict(zip(jobs, pool.map(_encode, jobs.values())))
    shared.mkdir()
    urls = {}
    for digest, data in packed.items():
        if counts[digest] > 1:
            dest = shared / (sha256(data).hexdigest()[:24] + '.webp')
            dest.write_bytes(data)
            urls[digest] = dest

    for path, (doc, binary, embedded) in models.items():
        replacements = {}
        for image, digest in embedded:
            if digest in urls:
                image['uri'] = Path(os.path.relpath(urls[digest], path.parent)).as_posix()
                replacements[image.pop('bufferView')] = None
            elif packed[digest] != jobs[digest][2]:
                replacements[image['bufferView']] = packed[digest]
        if replacements:
            path.write_bytes(_repack(doc, binary, replacements))
    return sum(p.stat().st_size for p in [*paths, *shared.glob('*.webp')])
