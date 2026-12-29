"""Check the ad-hoc CodeDirectory page and resource hashes for both slices."""
from pathlib import Path
import hashlib, struct, sys

def verify(bundle):
    bundle=Path(bundle)
    data=(bundle/'Contents/MacOS/Dayfolio').read_bytes()
    assert struct.unpack_from('>II',data)==(0xcafebabe,2)
    for index in range(2):
        cpu,sub,offset,size,align=struct.unpack_from('>5I',data,8+20*index)
        assert offset%(2**align)==0
        raw=data[offset:offset+size]
        assert struct.unpack_from('<III',raw)==(0xfeedfacf,cpu,sub)
        ncmds=struct.unpack_from('<I',raw,16)[0]
        p=32
        for _ in range(ncmds):
            cmd,n=struct.unpack_from('<II',raw,p)
            if cmd==0x1d:
                base,length=struct.unpack_from('<II',raw,p+8)
                break
            p+=n
        else:
            raise ValueError("no code signature")
        sig=raw[base:base+length]
        magic,sz,n=struct.unpack_from('>III',sig)
        assert magic==0xfade0cc0
        entries=dict(struct.unpack_from('>II',sig,12+i*8) for i in range(n))
        cd=sig[entries[0]:]
        magic,size,version,flags,hashoff,ident,special,slots,limit=struct.unpack_from('>9I',cd)
        hlen,digest,platform,page=struct.unpack_from('>4B',cd,36)
        print(f"cpu={cpu:x} flags={flags:x} hash={digest} pages={slots} special={special}")
        assert magic==0xfade0c02 and flags & 2 and hlen==32 and digest==2 and limit==base
        assert cd[ident:].split(b'\0')[0]==b'local.dayfolio.research'
        bs=1<<page
        assert slots==(base+bs-1)//bs
        for i in range(slots):
            h=hashlib.sha256(raw[i*bs:min((i+1)*bs,limit)]).digest()
            assert h==cd[hashoff+i*hlen:hashoff+(i+1)*hlen], i
        for i,name in [(1,'Info.plist'),(3,'_CodeSignature/CodeResources')]:
            h=hashlib.sha256((bundle/'Contents'/name).read_bytes()).digest()
            assert h==cd[hashoff-i*hlen:hashoff+(1-i)*hlen], name
    print('Ad-hoc CodeDirectory checks passed. This is not Developer ID signing or notarization.')

if __name__=='__main__':
    verify(sys.argv[1])
