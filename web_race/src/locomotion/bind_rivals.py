"""Match every published standing vertex to its original weighted Studio vertex.

The publisher kept a subset of the native indices. Repeat its face filtering,
then prove the order against the archived pre-compression attributes and the
released GLB. Nothing is read from Blender at run time. Rebuild with
py -3 src/locomotion/bind_rivals.py from web_race.
"""
from pathlib import Path
import json
import struct
import hashlib
import numpy as np

HERE = Path(__file__).resolve().parent
WEB = HERE.parents[1]
RIVALS = WEB.parent / 'rivals_pack' / 'work'
ASSETS = WEB / 'public' / 'assets'
OUT = HERE / 'bindings'
OUT.mkdir(exist_ok=True)


def gl(p):
    return p[..., [0, 2, 1]] * np.array([1, 1, -1], 'f')


def clean_ids(w):
    # Same index-only reduction as rivals_pack/scripts/release.py.
    p = np.load(w/'apose.npy')
    tris = np.fromfile(w/'stand.bin', 'uint32').reshape(-1, 3)
    a, b, c = p[tris].transpose(1, 0, 2)
    tris = tris[np.linalg.norm(np.cross(b-a,c-a), axis=1)>1e-13]
    _, weld = np.unique(p,axis=0,return_inverse=True)
    _, unique = np.unique(np.sort(weld.ravel()[tris],axis=1),axis=0,return_index=True)
    ids, indices = np.unique(tris[np.sort(unique)],return_inverse=True)
    return ids, indices.reshape(-1,3)


def validate(w, ids, height):
    asset = ASSETS/'rivals'/'standing'/(w.name+'.glb')
    assert asset.read_bytes()==(w/'standPack.glb').read_bytes()
    raw = (w/'standPack.dat').read_bytes()
    desc = json.loads((w/'standPack.json').read_text())
    def attribute(i, n):
        view = desc['bufferViews'][desc['accessors'][i]['bufferView']]
        return np.frombuffer(raw,dtype='f',count=n*len(ids),offset=view['byteOffset']).reshape(-1,n)
    p = gl(np.load(w/'apose.npy')[ids])
    p[:,1] -= p[:,1].min()
    p *= height/p[:,1].max()
    assert np.array_equal(attribute(0,3),p)
    assert np.array_equal(attribute(2,2),np.fromfile(w/'uv.bin','f').reshape(-1,2)[ids])
    return p


def normals(vertices, triangles, weld):
    # Average across UV seams while keeping the original UVs and triangles.
    a,b,c=vertices[triangles].transpose(1,0,2)
    face=np.cross(b-a,c-a)
    ids=weld[triangles].ravel()
    n=np.column_stack([np.bincount(ids, np.repeat(axis,3)) for axis in face.T])[weld]
    return np.rint(127*n/np.maximum(np.linalg.norm(n,axis=1,keepdims=True),1e-9)).astype('i1')


def binding(w):
    height=json.loads((w/'entry.json').read_text(encoding='utf8'))['height']
    ids,triangles=clean_ids(w)
    stand=validate(w,ids,height)
    native=gl(np.load(w/'rest.npy')[ids]).astype(float)
    seat=gl(np.load(w/'final.npy')[ids]).astype(float)
    src=np.load(w/'weights.npy')[ids]/2048.
    weld=np.load(w/'weld.npy')[ids]
    assert np.allclose(src.sum(1),1)
    # Separate the original arm/hip bridges in the action rig. A vertex must
    # follow its own side of the web instead of stretching between two limbs.
    arm_columns=np.array([4,5,6,10,11,12])
    fraction=src[:,arm_columns].sum(1)
    bridge=(native[:,1]<1.07)&(fraction>0)&(fraction<1)
    keep_arm=bridge&(fraction>=.5)
    src[np.ix_(keep_arm,np.setdiff1d(np.arange(16),arm_columns))]=0
    src[np.ix_(bridge&~keep_arm,arm_columns)]=0
    src/=src.sum(1,keepdims=True)
    rig=json.loads((w/'rig.json').read_text())['bones']
    bones={key:gl(np.array(a)) for key,(a,b,parent) in rig.items()}
    assert list(bones)[:4]==['root','spine','neck','head']
    scale=height/1.78
    out=native/scale
    weights=np.zeros((len(ids),36))
    # The old trunk was a single segment. Distribute it across the three
    # independently animated vertebrae and retain the native head isolation.
    shoulder=bones['upper_arm.L'][1]
    hip=bones['spine'][1]
    out[:,1]=np.interp(native[:,1],[0,hip,shoulder,bones['head'][1],height],
                       [0,.966,1.414,1.579,1.78])
    weights[:,1]=src[:,0]
    trunk=np.interp(out[:,1],[1.06,1.187,1.315],[2,3,4])
    for i in (2,3,4):
        weights[:,i]=src[:,1]*np.maximum(0,1-np.abs(trunk-i))
    weights[:,5:7]=src[:,2:4]
    torso=out.copy()
    for side,sign,k,j in [('L',-1,4,9),('R',1,10,23)]:
        upper,elbow,palm,thigh,knee,ankle=[bones[n+'.'+side] for n in
            ['upper_arm','forearm','hand','thigh','shin','foot']]
        arm=src[:,k:k+3].sum(1)
        leg=src[:,k+3:k+6].sum(1)
        # Align the six measured limb joints to P1's canonical bind pose.
        # Lift/retract along the limb, preserving the cross-section of each suit.
        def fit(source,target):
            y=native[:,1]
            return np.column_stack([
                np.interp(y,source[:,1],target[:,a]-source[:,a]/scale) for a in range(3)
            ])+native/scale
        arm_xyz=fit(np.array([palm,elbow,upper]),np.array([
            [sign*.272,.934,.025],[sign*.231,1.18,.062],[sign*.186,1.414,.054]]))
        foot=(src[:,k+5]>.8)&(native[:,1]<.082)
        ground=native[foot,1].min()
        toe=ankle.copy()
        toe[1]=ground
        legs=fit(np.array([toe,ankle,knee,thigh]),np.array([
            [sign*.1725,0,.088],[sign*.1725,.098,.088],
            [sign*.122,.532,.022],[sign*.093,.967,-.005]]))
        out+=(arm_xyz-torso)*arm[:,None]+(legs-torso)*leg[:,None]
        weights[:,j]=src[:,k]
        weights[:,j+1]=src[:,k+1]
        weights[:,j+3]=src[:,k+2]
        weights[:,j+7:j+9]=src[:,k+3:k+5]
        u=np.clip((.008-legs[:,2])/.095,0,1)
        bend=u*u*(3-2*u)
        weights[:,j+10]=src[:,k+5]*(1-bend)
        weights[:,j+11]=src[:,k+5]*bend
    # Some scans have a narrow web between the glove and thigh. Do not stretch
    # those few bridge faces across the air when the hand swings forwards.
    remove=np.flatnonzero(np.any(bridge[triangles],axis=1)&
        (np.min(fraction[triangles],axis=1)<.5)&(np.max(fraction[triangles],axis=1)>=.5))
    tris=np.delete(triangles,remove,axis=0)
    order=np.argsort(-weights,axis=1,kind='stable')[:,:4]
    gain=np.take_along_axis(weights,order,axis=1)
    gain/=gain.sum(1,keepdims=True)
    ticks=np.rint(gain*65535).astype(int)
    ticks[:,0]+=65535-ticks.sum(1)
    assert ticks.min()>=0 and ticks.max()<=65535
    # Fixed-point displacements from the published A-pose, not a second mesh.
    # The seated endpoint comes from the same original vertex, before the
    # independent simplification of the riding GLB.
    def xyz(q):
        delta=np.rint((q-stand)*10000)
        assert abs(delta).max()<32768
        return delta.astype('<i2').tobytes()
    payload=b''.join([struct.pack('<4sIII',b'AST1',len(ids),len(triangles),len(remove)),
        order.astype('u1').tobytes(),ticks.astype('<u2').tobytes(),
        xyz(out),xyz(seat/scale),normals(out,tris,weld).tobytes(),normals(seat,tris,weld).tobytes(),
        remove.astype('<u2').tobytes()])
    target=OUT/(w.name+'.bin')
    target.write_bytes(payload)
    print(w.name,len(ids),'vertices,',len(remove),'bridge faces,',len(payload),'bytes',
          hashlib.sha256(payload).hexdigest()[:16])


if __name__=='__main__':
    for folder in sorted(RIVALS.glob('R[1-6]_*')):
        binding(folder)
