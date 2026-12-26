"""Rebuild the local CJK variable font from UI sources and displayed metadata."""
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools import subset
from fontTools.varLib.instancer import instantiateVariableFont
import re, json
root=Path(__file__).resolve().parents[1]
src=root/'src'
assets=root/'public/assets'
files=[root/'index.html', *[p for p in src.rglob('*') if p.suffix in {'.ts','.css','.html'}]]
copy='赤影霜翎浑仪玄甲碧落鎏沙墨影面甲特写战报结算冠军自由探索'
for p in files: copy+=p.read_text(encoding='utf-8-sig')
for p in [assets/'track_spline.json',assets/'rivals/rivals_manifest.json',assets/'vehicles/vehicles_manifest.json']:
    copy+=str(json.loads(p.read_text(encoding='utf-8-sig')))
codes={ord(ch) for ch in re.findall(r'[\u3400-\u9fff\u3000-\u303f\uff01-\uff60]',copy)}
font=TTFont(r'C:\Windows\Fonts\NotoSansSC-VF.ttf')
options=subset.Options()
sub=subset.Subsetter(options=options)
sub.populate(unicodes=codes)
sub.subset(font)
instantiateVariableFont(font,{'wght':(700,700,900)},inplace=True)
font.flavor='woff2'
out=root/'public/optic/noto-sans-sc.woff2'
font.save(out)
saved=TTFont(out)
axis=next(a for a in saved['fvar'].axes if a.axisTag=='wght')
assert (axis.minValue,axis.maxValue)==(700,900)
assert not codes-saved.getBestCmap().keys(),codes-saved.getBestCmap().keys()
print(len(codes),'characters, weights 700-900,', out.stat().st_size,'bytes. No missing glyphs.')
