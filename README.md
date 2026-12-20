# Firmas PDF

Aplicación web instalable para firmar y editar PDF, unir archivos, convertir imágenes a PDF y PDF a JPG.
Sin publicidad y sin servidor: todo se procesa en tu equipo y las firmas se guardan solo en tu navegador.

## Usar en Windows sin publicar

Doble clic en `Abrir Firmas PDF.bat` (requiere Python). En Chrome o Edge puedes usar
"Instalar aplicación" en la barra de direcciones.

## Publicar en GitHub Pages (para usarla en el celular)

1. En GitHub, crea un repositorio nuevo, por ejemplo `firmas-pdf` (público si tu cuenta es gratuita).
2. "Add file" > "Upload files": arrastra la carpeta `docs` completa, `README.md`, `servidor.py` y el `.bat`.
   **No subas documentos ni imágenes de firmas.**
3. En "Settings" > "Pages", elige "Deploy from a branch", rama `main`, carpeta `/docs`.
4. A los pocos minutos la app estará en `https://TU-USUARIO.github.io/firmas-pdf/`.
5. En Android, abre esa dirección en Chrome y elige "Instalar aplicación" o "Agregar a pantalla principal".

GitHub permite subir hasta 100 archivos por vez desde el navegador; si no acepta todo junto, sube las
subcarpetas de `docs/vendor` por partes, o usa GitHub Desktop.

## Firmas

- Nombra cada PNG como la persona: `Juan Perez.png`. No importan mayúsculas ni tildes.
- Se guardan por dispositivo y por dirección: hay que cargarlas una vez en la PC y otra en el celular.
- Si borras los datos del navegador se pierden; conserva tus PNG originales.

## Límites

- La firma es una imagen, no una firma digital con certificado.
- "Cambiar texto" tapa el original y escribe encima; el texto anterior sigue dentro del archivo.
  No sirve para ocultar información confidencial.
- La colocación automática necesita PDF con texto seleccionable (no escaneados).

## Librerías incluidas

pdf-lib, PDF.js y JSZip (ver licencias en `docs/vendor`).
