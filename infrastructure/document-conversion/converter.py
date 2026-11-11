#!/usr/bin/python3
"""Single-use, fail-closed DOCX converter. Only framed output reaches stdout."""
import datetime as dt
import contextlib
import ctypes
import hashlib
import io
import json
import math
import os
import pathlib
import posixpath
import re
import selectors
import signal
import stat
import struct
import subprocess
import sys
import time
import zipfile
from defusedxml import ElementTree as XML

MIB = 1024 * 1024
MAX_FILE = 15 * MIB
MAGIC = b'SGTCADOCX1\n'
# InitialPage=0 omits the catalog /OpenAction view destination LibreOffice would write; active() also
# accepts only an explicit page destination in the catalog as defence in depth.
PDF_EXPORT = 'pdf:writer_pdf_Export:{"InitialPage":{"type":"long","value":"0"}}'
REJECT = {'estrutura_invalida', 'malware', 'hash_divergente', 'conteudo_ativo', 'limite_documento'}
TRANSIENT = {'scanner_indisponivel', 'timeout', 'erro_leitura', 'conversor_indisponivel', 'saida_invalida', 'erro_armazenamento', 'erro_interno'}
ACTIVE = {'/JavaScript', '/JS', '/OpenAction', '/AA', '/Launch', '/EmbeddedFiles', '/RichMedia', '/AcroForm', '/XFA', '/SubmitForm', '/ImportData', '/URI', '/GoToR', '/GoToE', '/Sound', '/Movie', '/3D', '/Rendition'}
CT = 'http://schemas.openxmlformats.org/package/2006/content-types'
REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
# Printer settings are the only accepted binary part: small, at its canonical path, never OLE.
PRINTER_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.printerSettings'
PRINTER_PATH = re.compile(r'word/printerSettings/printerSettings[0-9]+\.bin')
MAX_PRINTER = 65536
MS_REL_PREFIX = 'http://schemas.microsoft.com/office/2007/relationships/'
EXTRA_REL_KINDS = {MS_REL_PREFIX+'stylesWithEffects', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail'}
REL_KINDS = {'customXml','customXmlProps','printerSettings','officeDocument','image','styles','numbering','settings','webSettings','fontTable','theme','header','footer','footnotes','endnotes','comments','extended-properties','custom-properties','metadata/core-properties'}
CONTENT_TYPES = {'application/xml','application/vnd.openxmlformats-package.relationships+xml',
    'application/vnd.openxmlformats-package.core-properties+xml',
    'application/vnd.openxmlformats-officedocument.extended-properties+xml',
    'application/vnd.openxmlformats-officedocument.custom-properties+xml',
    'application/vnd.openxmlformats-officedocument.theme+xml','image/png','image/jpeg','image/gif',
    'application/vnd.openxmlformats-officedocument.customXmlProperties+xml','application/vnd.ms-word.stylesWithEffects+xml',
    PRINTER_MIME} | {
    'application/vnd.openxmlformats-officedocument.wordprocessingml.'+suffix+'+xml' for suffix in
    ('document.main','styles','numbering','settings','webSettings','fontTable','header','footer','footnotes','endnotes','comments')}
NS = {CT, REL, WORD, 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
      'http://schemas.openxmlformats.org/drawingml/2006/main', 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
      'http://schemas.openxmlformats.org/drawingml/2006/picture', 'http://schemas.openxmlformats.org/markup-compatibility/2006',
      'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes', 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
      'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties', 'http://purl.org/dc/elements/1.1/',
      'http://purl.org/dc/terms/', 'http://www.w3.org/2001/XMLSchema-instance', 'http://www.w3.org/XML/1998/namespace',
      # Closed list of standard Microsoft/LibreOffice namespaces. Dangerous elements are still refused by name in xml().
      'http://schemas.microsoft.com/office/word/2006/wordml', 'http://schemas.microsoft.com/office/word/2010/wordml',
      'http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing', 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup',
      'http://schemas.microsoft.com/office/word/2010/wordprocessingShape', 'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas',
      'http://schemas.microsoft.com/office/word/2010/wordprocessingInk', 'http://schemas.microsoft.com/office/word/2012/wordml',
      'http://schemas.microsoft.com/office/word/2015/wordml/symex', 'http://schemas.microsoft.com/office/word/2016/wordml/cid',
      'http://schemas.microsoft.com/office/word/2018/wordml', 'http://schemas.microsoft.com/office/word/2018/wordml/cex',
      'http://schemas.microsoft.com/office/word/2020/wordml/sdtdatahash',
      'http://schemas.openxmlformats.org/officeDocument/2006/math', 'http://schemas.openxmlformats.org/officeDocument/2006/bibliography',
      'http://schemas.openxmlformats.org/officeDocument/2006/customXml', 'http://schemas.openxmlformats.org/schemaLibrary/2006/main',
      'urn:schemas-microsoft-com:office:office', 'urn:schemas-microsoft-com:office:word', 'urn:schemas-microsoft-com:vml',
      'urn:schemas-microsoft-com:mac:vml', 'http://schemas.microsoft.com/office/mac/office/2008/main', 'http://purl.org/dc/dcmitype/'}

class Failure(Exception):
    def __init__(self, reason, rejected=False):
        self.reason, self.rejected = reason, rejected

class Budget:
    def __init__(self, seconds=240): self.end = time.monotonic() + seconds
    def remaining(self, reserve=0):
        left = self.end - time.monotonic() - reserve
        if left <= 0: raise Failure('timeout')
        return left

def run(argv, budget, limit=65536):
    """Drain both pipes concurrently; kill the complete process group on every exit."""
    budget.remaining(2)
    # Become the reaper for grandchildren before launching a tool. This also
    # lets cleanup observe (and reap) descendants after their parent exits.
    if sys.platform != 'linux' or ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) != 0:
        raise Failure('conversor_indisponivel')
    try:
        child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            start_new_session=True, env={'PATH':'/usr/bin:/bin', 'LC_ALL':'C', 'TZ':'UTC', 'HOME':'/work', 'TMPDIR':'/work'})
    except OSError as exc: raise Failure('conversor_indisponivel') from exc
    data, total = bytearray(), 0
    selector = selectors.DefaultSelector()
    try:
        for pipe in (child.stdout, child.stderr):
            os.set_blocking(pipe.fileno(), False)
            selector.register(pipe, selectors.EVENT_READ)
        while selector.get_map():
            for key, _ in selector.select(min(.1, budget.remaining(2))):
                chunk = os.read(key.fileobj.fileno(), 8192)
                if not chunk: selector.unregister(key.fileobj); continue
                total += len(chunk)
                if total > limit: raise Failure('saida_invalida')
                if key.fileobj is child.stdout: data.extend(chunk)
        code = child.wait(timeout=budget.remaining(2))
        return code, bytes(data)
    finally:
        selector.close()
        # LibreOffice may spawn descendants. No descendants may survive the phase.
        try: os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError: pass
        try: child.wait(timeout=2)
        except subprocess.TimeoutExpired: raise Failure('erro_interno')
        child.stdout.close(); child.stderr.close()
        cleanup_end = min(budget.end, time.monotonic() + 2)
        while True:
            try:
                while os.waitpid(-child.pid, os.WNOHANG)[0]: pass
            except ChildProcessError: pass
            try: os.killpg(child.pid, 0)
            except ProcessLookupError: break
            if time.monotonic() >= cleanup_end: raise Failure('erro_interno')
            time.sleep(.01)

@contextlib.contextmanager
def regular(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        before = os.fstat(stream.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or not 0 < before.st_size <= MAX_FILE:
            raise Failure('limite_documento', True)
        yield stream
        after = os.fstat(stream.fileno())
        if after.st_nlink != 1 or (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns):
            raise Failure('erro_leitura')
        current = os.stat(path, follow_symlinks=False)
        if (current.st_dev, current.st_ino) != (before.st_dev, before.st_ino): raise Failure('erro_leitura')
def read_regular(path):
    with regular(path) as stream:
        data = stream.read(MAX_FILE + 1)
        if len(data) != os.fstat(stream.fileno()).st_size: raise Failure('erro_leitura')
        return data

def quiesce(budget):
    """Only in the dedicated PID namespace: reap even descendants that setsid()."""
    if os.getpid()!=1 or os.getuid()!=65532: raise Failure('conversor_indisponivel')
    deadline=min(budget.end,time.monotonic()+2)
    while True:
        try:
            while os.waitpid(-1,os.WNOHANG)[0]: pass
        except ChildProcessError: pass
        remaining=[]
        for path in pathlib.Path('/proc').iterdir():
            if not path.name.isdecimal() or int(path.name)==os.getpid(): continue
            try:
                status=(path/'status').read_text()
                uid=re.search(r'^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)',status,re.MULTILINE)
                if not uid or any(int(v)!=65532 for v in uid.groups()): raise Failure('erro_interno')
                remaining.append(int(path.name))
            except FileNotFoundError: continue
        if not remaining: return
        for pid in remaining:
            try: os.kill(pid,signal.SIGKILL)
            except ProcessLookupError: pass
        if time.monotonic()>=deadline: raise Failure('erro_interno')
        time.sleep(.01)

# Closed list of Word fields. Everything else (INCLUDETEXT, LINK, DDE, HYPERLINK, MACROBUTTON, ...) is active content.
MAX_FIELDS = 2000        # whole document; a long TOC has one PAGEREF per entry
MAX_FIELD_DEPTH = 4
MAX_INSTRUCTION = 1024
FORMATS = {x.casefold() for x in ('MERGEFORMAT','CHARFORMAT','Arabic','ROMAN','roman','ALPHABETIC','alphabetic','ARABICDASH','Upper','Lower','FirstCap','Caps','Ordinal','CardText','OrdText','Hex')}
BOOKMARK = re.compile(r'[A-Za-z0-9_]{1,255}')
RANGE = re.compile(r'[0-9]{1,2}(?:-[0-9]{1,2})?')
PLAIN = re.compile(r'[A-Za-z0-9 ,;._-]{0,200}')
STYLE = re.compile(r'[A-Za-z0-9 _.-]{1,64}')
INTEGER = re.compile(r'[0-9]{1,3}')
REF_SWITCHES = dict.fromkeys('hpnrwt', None)
FIELDS = {  # name: (min positionals, max positionals, positional validator, {switch letter: argument kind})
    'PAGE': (0,0,None,{}), 'NUMPAGES': (0,0,None,{}), 'SECTIONPAGES': (0,0,None,{}), 'SECTION': (0,0,None,{}),
    'TOC': (0,0,None,{'o':'range','u':None,'h':None,'z':None,'w':None,'x':None,'n':'optrange','l':'range','b':'bookmark','t':'plain','p':'plain','a':'plain','c':'plain'}),
    'REF': (1,1,BOOKMARK,REF_SWITCHES), 'PAGEREF': (1,1,BOOKMARK,REF_SWITCHES), 'NOTEREF': (1,1,BOOKMARK,REF_SWITCHES),
    'SEQ': (1,2,BOOKMARK,{'c':None,'h':None,'n':None,'r':'int','s':'int'}),
    'STYLEREF': (1,1,STYLE,dict.fromkeys('lnprtw',None)),
}
TOKEN = re.compile(r'\s*(?:"([^"\\]*)"|\\([A-Za-z*])|([^\s"\\]+))')

def field_allowed(instruction):
    """True only for a closed list of fields with a closed grammar of switches; anything doubtful is refused."""
    if not instruction.strip() or len(instruction) > MAX_INSTRUCTION or any(ord(ch) < 32 or ord(ch) == 127 for ch in instruction): return False
    tokens, at = [], 0
    while at < len(instruction.rstrip()):
        match = TOKEN.match(instruction, at)
        if not match or match.end() == at: return False
        tokens.append(('q',match[1]) if match[1] is not None else ('s',match[2]) if match[2] else ('w',match[3])); at = match.end()
    if not tokens or tokens[0][0] != 'w' or tokens[0][1].upper() not in FIELDS: return False
    low, high, validator, switches = FIELDS[tokens[0][1].upper()]
    positional, i = 0, 1
    while i < len(tokens):
        kind, value = tokens[i]; i += 1
        if kind == 's':
            if value == '*':  # general formatting switch, closed list
                if i >= len(tokens) or tokens[i][0] != 'w' or tokens[i][1].casefold() not in FORMATS: return False
                i += 1; continue
            letter = value.lower()
            if letter not in switches: return False
            arg = switches[letter]
            nxt = tokens[i] if i < len(tokens) else None
            if arg is None: continue
            if arg == 'optrange':
                if nxt and nxt[0] != 's' and RANGE.fullmatch(nxt[1]): i += 1
                continue
            if not nxt or nxt[0] == 's': return False
            i += 1
            if arg == 'range' and not RANGE.fullmatch(nxt[1]): return False
            if arg == 'plain' and not (nxt[0] == 'q' and PLAIN.fullmatch(nxt[1])): return False
            if arg == 'bookmark' and not BOOKMARK.fullmatch(nxt[1]): return False
            if arg == 'int' and not INTEGER.fullmatch(nxt[1]): return False
        else:
            positional += 1
            if positional > high or not (validator.fullmatch(value) and (kind == 'w' or validator is STYLE)): return False
    return positional >= low

def check_fields(root, counter):
    """Walk in document order; complex fields (fldChar/instrText, possibly split across runs) and fldSimple use the same closed list."""
    W = '{'+WORD+'}'
    stack = []  # each: [instruction fragments, in_instruction_phase]
    def seen():
        counter[0] += 1
        if counter[0] > MAX_FIELDS: raise Failure('limite_documento', True)
    for element in root.iter():
        if element.tag == W+'fldSimple':
            seen()
            if not field_allowed(element.get(W+'instr', '')): raise Failure('conteudo_ativo', True)
        elif element.tag == W+'delInstrText': raise Failure('conteudo_ativo', True)
        elif element.tag == W+'instrText':
            if not stack or not stack[-1][1] or len(element): raise Failure('conteudo_ativo', True)
            stack[-1][0].append(element.text or '')
        elif element.tag == W+'fldChar':
            kind = element.get(W+'fldCharType')
            if kind == 'begin':
                seen(); stack.append([[], True])
                if len(stack) > MAX_FIELD_DEPTH: raise Failure('limite_documento', True)
            elif kind in ('separate','end'):
                if not stack: raise Failure('estrutura_invalida', True)
                if stack[-1][1]:
                    if not field_allowed(''.join(stack[-1][0])): raise Failure('conteudo_ativo', True)
                    stack[-1][1] = False
                elif kind == 'separate': raise Failure('estrutura_invalida', True)
                if kind == 'end': stack.pop()
            else: raise Failure('estrutura_invalida', True)
    if stack: raise Failure('estrutura_invalida', True)

def xml(data, counter=None):
    for _, declaration in XML.iterparse(io.BytesIO(data), events=('start-ns',), forbid_dtd=True, forbid_entities=True, forbid_external=True):
        if declaration[1] not in NS: raise Failure('estrutura_invalida', True)
    root = XML.fromstring(data, forbid_dtd=True, forbid_entities=True, forbid_external=True)
    stack, count = [(root, 1)], 0
    while stack:
        element, depth = stack.pop(); count += 1
        if depth > 128 or count > 100000: raise Failure('limite_documento', True)
        if not element.tag.startswith('{'): raise Failure('estrutura_invalida', True)
        # o:OLEObject (VML/Office namespace, accepted as a namespace for ordinary drawings) is OLE embedding/linking: never allowed.
        if element.tag in {'{'+WORD+'}'+tag for tag in ('object','altChunk','control')} | {'{urn:schemas-microsoft-com:office:office}OLEObject'}:
            raise Failure('conteudo_ativo', True)
        for name in [element.tag, *element.attrib]:
            if name.startswith('{') and name[1:].split('}')[0] not in NS: raise Failure('estrutura_invalida', True)
        stack.extend((child, depth + 1) for child in element)
    check_fields(root, counter if counter is not None else [0])
    return root

def inspect_docx(data, budget):
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            entries = archive.infolist(); names = set(); total = 0; roots = {}; relations = []; fields = [0]
            if not 1 <= len(entries) <= 1000: raise Failure('limite_documento', True)
            for item in entries:
                budget.remaining(); name = item.filename
                if name.casefold() in {n.casefold() for n in names} or '\\' in name or name.startswith('/') or any(p in ('', '.', '..') for p in name.split('/')) or ':' in name or any(ord(ch)<32 for ch in name):
                    raise Failure('estrutura_invalida', True)
                names.add(name); total += item.file_size
                if item.flag_bits & 0x41 or item.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED): raise Failure('estrutura_invalida', True)
                if stat.S_IFMT(item.external_attr >> 16) not in (0, stat.S_IFREG): raise Failure('estrutura_invalida', True)
                if item.file_size > MAX_FILE or total > 60*MIB or item.file_size > max(1,item.compress_size)*100: raise Failure('limite_documento', True)
                lower = name.lower()
                if any(s in lower for s in ('vbaproject', 'macros', 'embeddings/', 'activex/', 'oleobject')): raise Failure('conteudo_ativo', True)
                content = archive.read(item)  # zipfile verifies CRC before returning
                if content.startswith(b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'): raise Failure('conteudo_ativo', True)
                if lower.endswith(('.xml', '.rels')):
                    root = xml(content, fields); roots[name] = root
                    if lower.endswith('.rels'):
                        if root.tag != '{'+REL+'}Relationships': raise Failure('estrutura_invalida', True)
                        ids = set()
                        for relation in root:
                            target = relation.get('Target', ''); ident = relation.get('Id')
                            kind = relation.get('Type', '')
                            if relation.tag != '{'+REL+'}Relationship' or not ident or ident in ids or not target: raise Failure('estrutura_invalida', True)
                            ids.add(ident)
                            if relation.get('TargetMode', 'Internal') != 'Internal' or re.match(r'^[a-zA-Z][a-zA-Z0-9+.-]*:',target) or target.startswith(('/', '\\')) or '\\' in target or '%' in target: raise Failure('conteudo_ativo', True)
                            prefix='http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
                            package='http://schemas.openxmlformats.org/package/2006/relationships/'
                            if not ((kind.startswith(prefix) and kind[len(prefix):] in REL_KINDS) or kind == package+'metadata/core-properties' or kind in EXTRA_REL_KINDS): raise Failure('conteudo_ativo', True)
                            base = '' if name == '_rels/.rels' else posixpath.dirname(posixpath.dirname(name))
                            resolved = posixpath.normpath(posixpath.join(base,target))
                            if resolved.startswith('../') or resolved == '..' or '#' in target or '?' in target or '&' in target: raise Failure('estrutura_invalida', True)
                            relations.append((name,kind,resolved))
            if not {'[Content_Types].xml','_rels/.rels','word/document.xml'} <= names: raise Failure('estrutura_invalida', True)
            types = roots['[Content_Types].xml']
            if types.tag != '{'+CT+'}Types' or roots['word/document.xml'].tag != '{'+WORD+'}document': raise Failure('estrutura_invalida', True)
            for origin,kind,target in relations:
                if target not in names: raise Failure('estrutura_invalida', True)
            office = [target for origin,kind,target in relations if origin == '_rels/.rels' and kind.endswith('/officeDocument')]
            if office != ['word/document.xml']: raise Failure('estrutura_invalida', True)
            main = False; defaults = {}; overrides = {}
            for item in types:
                mime = item.get('ContentType', '')
                if item.tag not in ('{'+CT+'}Default','{'+CT+'}Override') or not mime: raise Failure('estrutura_invalida', True)
                if any(t in mime.lower() for t in ('macro', 'oleobject', 'activex', 'vba')): raise Failure('conteudo_ativo', True)
                if mime not in CONTENT_TYPES: raise Failure('estrutura_invalida', True)
                if item.tag == '{'+CT+'}Default':
                    key=item.get('Extension','')
                    if not re.fullmatch('[A-Za-z0-9]+',key) or key.lower() in defaults: raise Failure('estrutura_invalida', True)
                    defaults[key.lower()] = mime
                else:
                    key=item.get('PartName','')
                    if not key.startswith('/') or key[1:] not in names or key in overrides: raise Failure('estrutura_invalida', True)
                    overrides[key]=mime
                if item.get('PartName') == '/word/document.xml':
                    main = mime == 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
            if not main: raise Failure('estrutura_invalida', True)
            for name in names - {'[Content_Types].xml'}:
                mime=overrides.get('/'+name,defaults.get(name.rsplit('.',1)[-1].lower()))
                if not mime: raise Failure('estrutura_invalida', True)
                if name.endswith('.rels') and mime != 'application/vnd.openxmlformats-package.relationships+xml': raise Failure('estrutura_invalida', True)
                if mime.endswith('+xml') or mime == 'application/xml':
                    if name not in roots: raise Failure('estrutura_invalida', True)
                elif mime in ('image/png','image/jpeg','image/gif'):
                    content=archive.read(name)
                    signature={'image/png':(b'\x89PNG\r\n\x1a\n',),'image/jpeg':(b'\xff\xd8\xff',),'image/gif':(b'GIF87a',b'GIF89a')}[mime]
                    if not content.startswith(signature): raise Failure('estrutura_invalida', True)
                elif mime == PRINTER_MIME:
                    if not PRINTER_PATH.fullmatch(name) or archive.getinfo(name).file_size > MAX_PRINTER: raise Failure('estrutura_invalida', True)
                else: raise Failure('estrutura_invalida', True)
    except Failure: raise
    except Exception as exc: raise Failure('estrutura_invalida', True) from exc

def metadata(budget):
    def text(argv):
        code, output = run(argv, budget, 4096)
        if code: raise Failure('scanner_indisponivel')
        return output.decode('ascii').strip()
    lo = text(['/usr/bin/libreoffice','--version'])
    q = text(['/usr/bin/qpdf','--version']).splitlines()[0]
    c = text(['/usr/bin/clamscan','--version'])
    lm = re.fullmatch(r'LibreOffice ([0-9]+(?:\.[0-9]+){2,3})(?: [A-Za-z0-9():.+_-]{1,80})?',lo)
    qm = re.fullmatch(r'qpdf version ([A-Za-z0-9.+_-]{1,60})',q)
    cm = re.fullmatch(r'ClamAV (1\.(4|5)\.([0-9]+))/([1-9][0-9]*)/(.{1,80})',c)
    if not all((lm,qm,cm)) or not scanner_supported(cm[1]): raise Failure('scanner_indisponivel')
    published = dt.datetime.strptime(cm[5],'%a %b %d %H:%M:%S %Y').replace(tzinfo=dt.timezone.utc)
    age = (dt.datetime.now(dt.timezone.utc)-published).total_seconds()
    if not 0 <= age <= 86400: raise Failure('scanner_indisponivel')
    return dict(schemaVersion=1,libreOfficeVersion=lm[1],qpdfVersion=qm[1],clamavVersion=cm[1],databaseVersion=int(cm[4]),databaseTimestamp=published.isoformat().replace('+00:00','Z'))

def scanner_supported(version):
    match=re.fullmatch(r'1\.(4|5)\.(0|[1-9][0-9]*)',version)
    return bool(match and int(match[2]) >= (6 if match[1]=='4' else 4))

def scan(path,budget):
    code,_ = run(['/usr/bin/clamscan','--no-summary','--stdout','--max-filesize=16M','--max-scansize=80M','--max-files=1200','--max-recursion=20','--alert-exceeds-max=yes',str(path)],budget)
    if code == 1: raise Failure('malware',True)
    if code != 0: raise Failure('scanner_indisponivel')

DEST_ARITY = {'/XYZ':3,'/Fit':0,'/FitB':0,'/FitH':1,'/FitV':1,'/FitBH':1,'/FitBV':1,'/FitR':4}

def active(value):
    if isinstance(value,dict): return any(k in ACTIVE or active(v) for k,v in value.items())
    if isinstance(value,list): return any(active(v) for v in value)
    return isinstance(value,str) and value in ACTIVE

def valid_open_action(dest,objects):
    if not isinstance(dest,list) or len(dest) < 2: return False
    page,kind,extras = dest[0],dest[1],dest[2:]
    if not isinstance(page,str) or not re.fullmatch(r'\d+ \d+ R',page) or not isinstance(kind,str) or kind not in DEST_ARITY or len(extras) != DEST_ARITY[kind]: return False
    if not all(x is None or (isinstance(x,(int,float)) and not isinstance(x,bool) and math.isfinite(x)) for x in extras): return False
    target = objects.get('obj:'+page)
    value = target.get('value') if isinstance(target,dict) else None
    return isinstance(value,dict) and value.get('/Type') == '/Page'

def pdf_active(objects):
    """Only a catalog /OpenAction that is an explicit view destination to a page is accepted."""
    for key,entry in objects.items():
        value = entry.get('value') if isinstance(entry,dict) else None
        if re.fullmatch(r'obj:\d+ \d+ R',key) and isinstance(value,dict) and value.get('/Type') == '/Catalog':
            if any(active(v) for k,v in entry.items() if k != 'value'): return True
            for k,v in value.items():
                if k == '/OpenAction':
                    if not valid_open_action(v,objects): return True
                elif k in ACTIVE or active(v): return True
        elif key in ACTIVE or active(entry): return True
    return False

def convert(expected,budget,resources):
    original = read_regular('/input/document.docx')
    if hashlib.sha256(original).hexdigest() != expected: raise Failure('hash_divergente',True)
    inspect_docx(original,budget); info = metadata(budget); scan('/input/document.docx',budget); quiesce(budget)
    profile = pathlib.Path('/work/profile'); profile.mkdir(mode=0o700)
    (profile/'user').mkdir(mode=0o700)
    (profile/'user/registrymodifications.xcu').write_text('''<?xml version="1.0"?><oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item><item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>0</value></prop></item></oor:items>''')
    out = pathlib.Path('/work/out'); out.mkdir(mode=0o700)
    code,_ = run(['/usr/bin/libreoffice','-env:UserInstallation=file:///work/profile','--headless','--nologo','--nodefault','--nofirststartwizard','--norestore','--infilter=Office Open XML Text','--convert-to',PDF_EXPORT,'--outdir',str(out),'/input/document.docx'],budget)
    if code: raise Failure('conversor_indisponivel')
    quiesce(budget)
    if {p.name for p in out.iterdir()} != {'document.pdf'}: raise Failure('saida_invalida')
    output = resources.enter_context(regular(out/'document.pdf'))
    pdf = output.read(MAX_FILE + 1)
    if len(pdf) != os.fstat(output.fileno()).st_size: raise Failure('erro_leitura')
    if not pdf.startswith(b'%PDF-'): raise Failure('saida_invalida')
    code,_ = run(['/usr/bin/qpdf','--check',str(out/'document.pdf')],budget)
    if code: raise Failure('saida_invalida')
    code,report = run(['/usr/bin/qpdf','--json=2','--json-stream-data=none','--json-key=qpdf',str(out/'document.pdf')],budget,8*MIB)
    if code: raise Failure('saida_invalida')
    structure = json.loads(report)
    if not isinstance(structure.get('qpdf'),list) or len(structure['qpdf']) != 2 or structure['qpdf'][0].get('jsonversion') != 2: raise Failure('saida_invalida')
    if not isinstance(structure['qpdf'][1],dict) or pdf_active(structure['qpdf'][1]): raise Failure('conteudo_ativo',True)
    code,pages = run(['/usr/bin/qpdf','--show-npages',str(out/'document.pdf')],budget,4096)
    if code or not re.fullmatch(rb'[1-9][0-9]*\s*',pages): raise Failure('saida_invalida')
    count = int(pages)
    if count > 300: raise Failure('limite_documento',True)
    scan(out/'document.pdf',budget)
    quiesce(budget)
    if read_regular('/input/document.docx') != original or read_regular(out/'document.pdf') != pdf: raise Failure('erro_leitura')
    budget.remaining()
    info.pop('schemaVersion')
    output.seek(0)
    return dict(schema=1,outcome='clean',inputSha256=expected,outputSha256=hashlib.sha256(pdf).hexdigest(),outputSize=len(pdf),pages=count,**info),output

def emit(header,pdf=b'',stream=None):
    encoded = json.dumps(header,separators=(',',':'),ensure_ascii=True).encode('utf-8')
    if len(encoded)>4096: raise ValueError('header_limit')
    stream = stream or sys.stdout.buffer
    stream.write(MAGIC+struct.pack('>I',len(encoded))+encoded)
    if hasattr(pdf, 'read'):
        digest=hashlib.sha256(); size=0
        while True:
            chunk=pdf.read(65536)
            if not chunk: break
            size+=len(chunk)
            if size>MAX_FILE: raise Failure('saida_invalida')
            digest.update(chunk); stream.write(chunk)
        if size!=header['outputSize'] or digest.hexdigest()!=header['outputSha256']: raise Failure('erro_leitura')
    else: stream.write(pdf)
    stream.flush()

def main():
    with contextlib.ExitStack() as resources:
        # The outer deadline also covers parsing, file checks and pipe emission.
        def expired(*_): raise Failure('timeout')
        signal.signal(signal.SIGALRM, expired); signal.setitimer(signal.ITIMER_REAL,240)
        try:
            if len(sys.argv)!=2 or not re.fullmatch('[0-9a-f]{64}',sys.argv[1]): raise Failure('hash_divergente',True)
            header,pdf = convert(sys.argv[1],Budget(),resources)
        except Failure as failure:
            resources.close()
            header,pdf = dict(schema=1,outcome='rejected' if failure.rejected else 'transient',reason=failure.reason),b''
        except Exception:
            resources.close()
            header,pdf = dict(schema=1,outcome='transient',reason='erro_interno'),b''
        emit(header,pdf)

if __name__ == '__main__': main()
