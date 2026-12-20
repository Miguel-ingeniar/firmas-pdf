"""Abre la aplicación en este equipo: python servidor.py"""
import functools
import http.server
import pathlib
import sys
import threading
import webbrowser

PORT = 8765
ROOT = pathlib.Path(__file__).resolve().parent / "docs"


class Handler(http.server.SimpleHTTPRequestHandler):
    # Windows a veces registra mal estos tipos y el navegador rechaza los módulos.
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".wasm": "application/wasm",
        ".webmanifest": "application/manifest+json",
    }

    def log_message(self, *args):
        pass


def main():
    url = f"http://localhost:{PORT}/"
    try:
        server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), functools.partial(Handler, directory=str(ROOT)))
    except OSError:
        webbrowser.open(url)  # ya estaba abierta en otra ventana
        return
    print(f"Firmas PDF en {url}\nDeja esta ventana abierta. Para cerrar: Ctrl+C")
    if "--sin-navegador" not in sys.argv:
        threading.Timer(0.5, webbrowser.open, [url]).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
