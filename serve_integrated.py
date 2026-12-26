"""Serve only the integrated Vite release on loopback. No project files exposed."""
import argparse
import functools
import http.server
from pathlib import Path
import threading
import urllib.request
import webbrowser

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "web_race/dist"
URL = "http://127.0.0.1:18780/"

class GameFiles(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".woff2":"font/woff2",".glb":"model/gltf-binary",".js":"text/javascript",".f32":"application/octet-stream"}
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()
    def log_message(self, fmt, *args):
        if len(args)>1 and str(args[1]).startswith(("4","5")):
            super().log_message(fmt,*args)
    def list_directory(self,path):
        self.send_error(403)

def run():
    parser=argparse.ArgumentParser()
    parser.add_argument('--no-browser', action='store_true')
    args=parser.parse_args()
    if not (DIST/'index.html').exists():
        raise SystemExit('Missing web_race/dist. Run npm.cmd run build in web_race first.')
    try:
        server=http.server.ThreadingHTTPServer(('127.0.0.1',18780),functools.partial(GameFiles,directory=str(DIST)))
    except OSError:
        with urllib.request.urlopen(URL,timeout=2) as response:
            if response.read()!=(DIST/'index.html').read_bytes():
                raise SystemExit('Port 18780 is already in use by another application.')
        if not args.no_browser: webbrowser.open(URL)
        return
    print('Changan Night Rain  '+URL+'   Ctrl+C to stop',flush=True)
    if not args.no_browser: threading.Timer(.25,webbrowser.open,args=[URL]).start()
    with server:
        try: server.serve_forever()
        except KeyboardInterrupt: pass
if __name__=='__main__': run()
