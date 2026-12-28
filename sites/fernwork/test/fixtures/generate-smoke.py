#!/usr/bin/env python3
"""Rebuilds the small real-format files in test/fixtures/smoke/ for test/smoke/. The files are committed, so the smoke
run needs none of these tools: ImageMagick, cjxl, avifenc, ffmpeg, LibreOffice and qpdf. All content is synthetic.
cloud.e57 is a 64-point coloured grid written once with pye57 and is not rebuilt here."""
import sqlite3
import struct
import subprocess
import tempfile
from pathlib import Path

OUT = Path(__file__).parent / 'smoke'
TEXT = 'Fernwork smoke test'

FODP = f"""<?xml version="1.0" encoding="UTF-8"?>
<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
  xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
  xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"
  xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"
  office:version="1.2" office:mimetype="application/vnd.oasis.opendocument.presentation">
  <office:body><office:presentation><draw:page draw:name="One">
    <draw:frame svg:x="2cm" svg:y="2cm" svg:width="20cm" svg:height="5cm"><draw:text-box><text:p>{TEXT} slide</text:p></draw:text-box></draw:frame>
  </draw:page></office:presentation></office:body>
</office:document>
"""


def run(*args, cwd=None):
    subprocess.run([str(arg) for arg in args], check=True, cwd=cwd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def images(tmp):
    base = tmp / 'base.png'
    run('magick', '-seed', '7', '-size', '640x480', 'plasma:fractal', '-depth', '8', '-alpha', 'off', '-define',
        'png:color-type=2', base)
    run('magick', base, '-quality', '85', OUT / 'photo.jpg')
    run('magick', base, '-quality', '85', '-interlace', 'JPEG', OUT / 'photo-progressive.jpg')
    plain = (OUT / 'photo.jpg').read_bytes()
    exif = b'Exif\0\0II*\0' + struct.pack('<IHHHIHHI', 8, 1, 0x0112, 3, 1, 6, 0, 0)  # Orientation 6: rotate 90 degrees
    (OUT / 'photo-exif-rotated.jpg').write_bytes(plain[:2] + b'\xff\xe1' + struct.pack('>H', len(exif) + 2) + exif + plain[2:])
    run('magick', base, '-colorspace', 'CMYK', '-quality', '85', OUT / 'photo-cmyk.jpg')
    run('magick', base, OUT / 'photo.png')
    run('magick', base, '-depth', '16', '-define', 'png:bit-depth=16', OUT / 'photo-16bit.png')
    run('magick', '-size', '320x240', 'xc:none', '-fill', 'rgb(30,110,220)', '-draw', 'circle 160,120 160,20',
        '-depth', '8', '-define', 'png:color-type=6', OUT / 'transparent.png')
    run('magick', base, '-quality', '85', OUT / 'photo.webp')
    run('magick', base, '-compress', 'LZW', OUT / 'photo.tiff')
    run('magick', base, 'BMP3:' + str(OUT / 'photo.bmp'))
    run('magick', base, '-resize', '256x256!', '-define', 'icon:auto-resize=256,48,16', OUT / 'icon.ico')
    run('magick', '-delay', '20', '-size', '160x120', 'xc:#c21f32', 'xc:#1f7ac2', 'xc:#1fc25a', '-loop', '0', OUT / 'animated.gif')
    run('avifenc', '-q', '60', '-s', '8', base, OUT / 'photo.avif')
    run('cjxl', '-q', '80', base, OUT / 'photo.jxl')
    (OUT / 'drawing.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240">'
                                     '<rect width="320" height="240" fill="#1f7ac2"/><circle cx="160" cy="120" r="80" fill="#fff"/></svg>')


def media():
    video = ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15:duration=1', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1']
    h264 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest']
    run('ffmpeg', '-y', *video, *h264, OUT / 'clip.mp4')
    run('ffmpeg', '-y', '-i', OUT / 'clip.mp4', '-c', 'copy', OUT / 'clip.mov')
    run('ffmpeg', '-y', '-i', OUT / 'clip.mp4', '-c', 'copy', OUT / 'clip.mkv')
    run('ffmpeg', '-y', '-i', OUT / 'clip.mp4', '-c:v', 'libx265', '-tag:v', 'hvc1', '-c:a', 'copy', OUT / 'clip-hevc.mov')
    run('ffmpeg', '-y', '-i', OUT / 'clip.mp4', '-c:v', 'libvpx', '-b:v', '300k', '-c:a', 'libvorbis', OUT / 'clip.webm')
    run('ffmpeg', '-y', '-f', 'lavfi', '-i', 'sine=frequency=550:duration=1', OUT / 'tone.wav')
    for name, codec in (('tone.mp3', 'libmp3lame'), ('tone.m4a', 'aac'), ('tone.flac', 'flac'), ('tone.ogg', 'libvorbis')):
        run('ffmpeg', '-y', '-i', OUT / 'tone.wav', '-c:a', codec, OUT / name)


def documents(tmp):
    (OUT / 'table.csv').write_text('Name,Value\nFernwork,42\nÄrger,7\n', encoding='utf-8')
    (OUT / 'table-excel-de.csv').write_bytes('Name;Wert\nFernwork;4,2\nÄrger;7\n'.encode('cp1252'))
    (OUT / 'data.json').write_text('[{"Name":"Fernwork","Value":42},{"Name":"Audit","Value":7}]\n')
    (OUT / 'notes.md').write_text(f'# {TEXT}\n\nValue **42**\n')
    (OUT / 'notes.txt').write_text(f'{TEXT}\nValue 42\n')
    (OUT / 'letter.rtf').write_text(r'{\rtf1\ansi\deff0 {\b ' + TEXT + r'}\par Value 42\par}')
    html = tmp / 'letter.html'
    html.write_text(f'<html><body><h1>{TEXT}</h1><p>Value 42</p></body></html>')
    table = tmp / 'table.csv'
    table.write_text(f'Name,Value\n{TEXT},42\nAudit,7\n')
    deck = tmp / 'deck.fodp'
    deck.write_text(FODP)
    office = ['soffice', f'-env:UserInstallation=file://{tmp}/lo', '--headless', '--convert-to']
    run(*office, 'docx:MS Word 2007 XML', '--outdir', tmp, html)
    run(*office, 'odt', '--outdir', tmp, html)
    run(*office, 'pdf:writer_web_pdf_Export', '--outdir', tmp, html)
    run(*office, 'xlsx', '--outdir', tmp, table)
    run(*office, 'ods', '--outdir', tmp, table)
    run(*office, 'pptx', '--outdir', tmp, deck)
    for source, target in (('letter.docx', 'letter.docx'), ('letter.odt', 'letter.odt'), ('table.xlsx', 'table.xlsx'),
                           ('table.ods', 'table.ods'), ('deck.pptx', 'deck.pptx'), ('letter.pdf', 'letter.pdf')):
        (OUT / target).write_bytes((tmp / source).read_bytes())
    run('qpdf', '--encrypt', 'smoke', 'smoke', '256', '--', OUT / 'letter.pdf', OUT / 'letter-encrypted.pdf')
    database = OUT / 'shop.sqlite'
    database.unlink(missing_ok=True)
    with sqlite3.connect(database) as connection:
        connection.execute('create table products (name text, price real)')
        connection.execute('insert into products values (?, 42.5)', (TEXT,))


def main():
    OUT.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        images(tmp)
        media()
        documents(tmp)


if __name__ == '__main__':
    main()
