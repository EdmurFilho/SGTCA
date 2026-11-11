import importlib.util
import html
import io
import json
import pathlib
import struct
import sys
import os
import tempfile
import time
import unittest
import zipfile

spec = importlib.util.spec_from_file_location('converter',pathlib.Path(__file__).with_name('converter.py'))
c = importlib.util.module_from_spec(spec); spec.loader.exec_module(c)

def fixture(extra=None, document=None):
    parts = {'[Content_Types].xml':f'<Types xmlns="{c.CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      '_rels/.rels':f'<Relationships xmlns="{c.REL}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      'word/document.xml':document or f'<w:document xmlns:w="{c.WORD}"><w:body><w:p><w:r><w:t>Olá, orientação sintética.</w:t></w:r></w:p></w:body></w:document>'}
    parts.update(extra or {})
    stream=io.BytesIO()
    with zipfile.ZipFile(stream,'w',zipfile.ZIP_STORED) as z:
        for name,value in parts.items(): z.writestr(name,value)
    return stream.getvalue()


FIXTURES = pathlib.Path(__file__).resolve().parents[2]/'tests'/'fixtures'/'docx-realistas'
OFFICE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
MS_NS = ('http://schemas.microsoft.com/office/word/2006/wordml','http://schemas.microsoft.com/office/word/2010/wordml',
    'http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing','http://schemas.microsoft.com/office/word/2010/wordprocessingGroup',
    'http://schemas.microsoft.com/office/word/2010/wordprocessingShape','http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas',
    'http://schemas.microsoft.com/office/word/2010/wordprocessingInk','http://schemas.microsoft.com/office/word/2012/wordml',
    'http://schemas.microsoft.com/office/word/2015/wordml/symex','http://schemas.microsoft.com/office/word/2016/wordml/cid',
    'http://schemas.microsoft.com/office/word/2018/wordml','http://schemas.microsoft.com/office/word/2018/wordml/cex',
    'http://schemas.microsoft.com/office/word/2020/wordml/sdtdatahash',
    'http://schemas.openxmlformats.org/officeDocument/2006/math','http://schemas.openxmlformats.org/officeDocument/2006/bibliography',
    'http://schemas.openxmlformats.org/officeDocument/2006/customXml','http://schemas.openxmlformats.org/schemaLibrary/2006/main',
    'urn:schemas-microsoft-com:office:office','urn:schemas-microsoft-com:office:word','urn:schemas-microsoft-com:vml',
    'urn:schemas-microsoft-com:mac:vml','http://schemas.microsoft.com/office/mac/office/2008/main','http://purl.org/dc/dcmitype/')

def types(defaults=(),overrides=()):
    return (f'<Types xmlns="{c.CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
        +''.join(f'<Default Extension="{e}" ContentType="{m}"/>' for e,m in defaults)
        +'<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        +''.join(f'<Override PartName="{p}" ContentType="{m}"/>' for p,m in overrides)+'</Types>')
def rels(*items,mode=''):
    return f'<Relationships xmlns="{c.REL}">'+''.join(f'<Relationship Id="r{i}" Type="{k}" Target="{t}"{mode}/>' for i,(k,t) in enumerate(items))+'</Relationships>'

class Tests(unittest.TestCase):
    def reject(self,data,reason=None):
        with self.assertRaises(c.Failure) as found: c.inspect_docx(data,c.Budget())
        self.assertTrue(found.exception.rejected)
        if reason: self.assertEqual(found.exception.reason,reason)
    def test_valid(self): c.inspect_docx(fixture(),c.Budget())
    def test_scanner_security_floor_is_numeric(self):
        for version in ('1.4.6','1.4.10','1.4.60','1.5.4','1.5.10','1.5.60'): self.assertTrue(c.scanner_supported(version),version)
        for version in ('1.4.5','1.5.3','1.6.0','2.0.0','1.4.6-rc1','1.4.06','1.4'): self.assertFalse(c.scanner_supported(version),version)
    def test_malformed_zip(self): self.reject(b'not a zip')
    def test_xml_dtd_entity(self):
        for payload in ('<!DOCTYPE a><a/>','<!DOCTYPE a [<!ENTITY x "boom">]><a>&x;</a>','<!DOCTYPE a SYSTEM "file:///etc/passwd"><a/>'):
            self.reject(fixture(document=payload))
    def test_bad_names(self):
        for name in ('../evil','/evil','a\\evil','a//evil','a/./b'):
            self.reject(fixture({name:'x'}))
    def test_macro_ole_external(self):
        self.reject(fixture({'word/vbaProject.bin':'x'}),'conteudo_ativo')
        self.reject(fixture({'word/embeddings/a.bin':'x'}),'conteudo_ativo')
        relation=f'<Relationships xmlns="{c.REL}"><Relationship Id="x" TargetMode="External" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://example.invalid/x"/></Relationships>'
        self.reject(fixture({'word/_rels/document.xml.rels':relation}),'conteudo_ativo')
    def test_crc(self):
        data=bytearray(fixture()); where=data.index(b'Ol\xc3\xa1'); data[where]=0x58; self.reject(bytes(data))
    def test_duplicate(self):
        data=io.BytesIO(fixture())
        with zipfile.ZipFile(data,'a') as z: z.writestr('word/document.xml','x')
        self.reject(data.getvalue())
    def test_limits(self): self.reject(fixture({'a.bin':b'x'*(c.MAX_FILE+1)}),'limite_documento')
    def test_unknown_namespace(self): self.reject(fixture(document='<x:document xmlns:x="urn:unknown"/>'))
    def test_unused_unknown_namespace(self): self.reject(fixture(document=f'<w:document xmlns:w="{c.WORD}" xmlns:unused="urn:unsupported"><w:body/></w:document>'))
    def test_common_parts(self):
        rels=f'<Relationships xmlns="{c.REL}">'+''.join(f'<Relationship Id="r{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/{kind}" Target="{name}"/>' for i,(kind,name) in enumerate([('styles','styles.xml'),('settings','settings.xml'),('header','header1.xml'),('image','media/image.png')]))+'</Relationships>'
        content_types=f'<Types xmlns="{c.CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
        document=f'<w:document xmlns:w="{c.WORD}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Ciência, ação e orientação: síntese portuguesa.</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr><w:headerReference r:id="r2"/></w:sectPr></w:body></w:document>'
        c.inspect_docx(fixture({'[Content_Types].xml':content_types,'word/_rels/document.xml.rels':rels,'word/styles.xml':f'<w:styles xmlns:w="{c.WORD}"/>','word/settings.xml':f'<w:settings xmlns:w="{c.WORD}"/>','word/header1.xml':f'<w:hdr xmlns:w="{c.WORD}"><w:p/></w:hdr>','word/media/image.png':b'\x89PNG\r\n\x1a\n' },document),c.Budget())
    def test_content_types_and_relationship_targets(self):
        self.reject(fixture({'[Content_Types].xml':f'<Types xmlns="{c.CT}"><Override PartName="/word/document.xml" ContentType="application/xml"/></Types>'}))
        self.reject(fixture({'word/a.bin':'untyped'}))
        self.reject(fixture({'word/Document.xml':'duplicate case'}))
        for target in ('../../outside','https://example.invalid/x','%2e%2e/outside','missing.xml'):
            rel=f'<Relationships xmlns="{c.REL}"><Relationship Id="x" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="{target}"/></Relationships>'
            self.reject(fixture({'word/_rels/document.xml.rels':rel}))
    def test_active_word_fields_and_ole_signature(self):
        self.reject(fixture(document=f'<w:document xmlns:w="{c.WORD}"><w:body><w:instrText>INCLUDETEXT file:///etc/passwd</w:instrText></w:body></w:document>'),'conteudo_ativo')
        self.reject(fixture({'word/payload.bin':b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'}),'conteudo_ativo')
    def test_zip_expansion_ratio_and_entry_count(self):
        stream=io.BytesIO()
        with zipfile.ZipFile(stream,'w',zipfile.ZIP_DEFLATED) as z: z.writestr('bomb.xml',b'x'*100000)
        self.reject(stream.getvalue(),'limite_documento')
        stream=io.BytesIO()
        with zipfile.ZipFile(stream,'w') as z:
            for i in range(1001): z.writestr(str(i),'x')
        self.reject(stream.getvalue(),'limite_documento')
        stream=io.BytesIO()
        with zipfile.ZipFile(stream,'w',zipfile.ZIP_STORED) as z:
            for i in range(5): z.writestr(str(i),b'x'*(13*c.MIB))
        self.reject(stream.getvalue(),'limite_documento')
    def test_real_fixtures(self):
        files=sorted(FIXTURES.glob('*.docx')); self.assertGreaterEqual(len(files),12)
        for path in files:
            if path.name.startswith('aceitar-'): c.inspect_docx(path.read_bytes(),c.Budget())
            elif path.name.startswith('recusar-'): self.reject(path.read_bytes())
            else: self.fail(path.name)
    def test_microsoft_namespaces_are_accepted_but_active_elements_stay_refused(self):
        declarations=' '.join(f'xmlns:n{i}="{uri}"' for i,uri in enumerate(MS_NS))
        c.inspect_docx(fixture(document=f'<w:document xmlns:w="{c.WORD}" {declarations}><w:body><w:p/></w:body></w:document>'),c.Budget())
        for body in ('<w:object/>','<w:p><w:r><w:object/></w:r></w:p>','<w:p><w:r><w:instrText>INCLUDETEXT "file:///etc/passwd"</w:instrText></w:r></w:p>',
                     '<w:fldSimple w:instr="INCLUDETEXT x"/>','<w:altChunk/>','<w:p><w:r><w:control/></w:r></w:p>',
                     '<w:p><w:r><w:object><o:OLEObject Type="Embed" ProgID="Word.Document"/></w:object></w:r></w:p>','<o:OLEObject Type="Link" ProgID="Excel.Sheet.12"/>'):
            self.reject(fixture(document=f'<w:document xmlns:w="{c.WORD}" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body>{body}</w:body></w:document>'),'conteudo_ativo' if 'OLEObject Type="Link"' not in body else None)
        self.reject(fixture(document=f'<w:document xmlns:w="{c.WORD}" xmlns:o="urn:schemas-microsoft-com:office:ole"><w:body/></w:document>'),'estrutura_invalida')
    def test_microsoft_relationships_and_parts(self):
        ms='http://schemas.microsoft.com/office/2007/relationships/stylesWithEffects'
        thumb='http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail'
        main=rels((OFFICE_REL+'customXml','../customXml/item1.xml'),(OFFICE_REL+'printerSettings','printerSettings/printerSettings1.bin'),(ms,'stylesWithEffects.xml'))
        ct=types([('bin','application/vnd.openxmlformats-officedocument.wordprocessingml.printerSettings'),('jpeg','image/jpeg')],
            [('/customXml/itemProps1.xml','application/vnd.openxmlformats-officedocument.customXmlProperties+xml'),('/word/stylesWithEffects.xml','application/vnd.ms-word.stylesWithEffects+xml')])
        parts={'[Content_Types].xml':ct,'word/_rels/document.xml.rels':main,'customXml/item1.xml':'<ds:datastoreItem xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml" ds:itemID="{X}"/>',
            'customXml/itemProps1.xml':'<ds:datastoreItem xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml" ds:itemID="{X}"/>',
            'customXml/_rels/item1.xml.rels':rels((OFFICE_REL+'customXmlProps','itemProps1.xml')),
            'word/stylesWithEffects.xml':f'<w:styles xmlns:w="{c.WORD}"/>','word/printerSettings/printerSettings1.bin':b'\x00'*3072,
            '_rels/.rels':rels((OFFICE_REL+'officeDocument','word/document.xml'),(thumb,'docProps/thumbnail.jpeg')),'docProps/thumbnail.jpeg':b'\xff\xd8\xff\xe0'}
        c.inspect_docx(fixture(parts),c.Budget())
        for kind in ('http://schemas.microsoft.com/office/2007/relationships/other','http://schemas.microsoft.com/office/2006/relationships/vbaProject',
                     'http://schemas.openxmlformats.org/package/2006/relationships/metadata/other','http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject',
                     'http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate','http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
                     'http://schemas.openxmlformats.org/officeDocument/2006/relationships/package'):
            self.reject(fixture({'word/_rels/document.xml.rels':rels((kind,'styles.xml')),'word/styles.xml':f'<w:styles xmlns:w="{c.WORD}"/>'}),'conteudo_ativo')
    def test_relationship_target_resolution(self):
        for target in ('../../outside','../word/../../x','missing.xml','../customXml/missing.xml','a?x','a#x','a&amp;b','/word/document.xml'):
            self.reject(fixture({'word/_rels/document.xml.rels':rels((OFFICE_REL+'customXml',target))}))
        self.reject(fixture({'word/_rels/document.xml.rels':rels((OFFICE_REL+'hyperlink','https://example.invalid/'),mode=' TargetMode="External"')}),'conteudo_ativo')
        self.reject(fixture({'word/_rels/document.xml.rels':rels((OFFICE_REL+'image','https://example.invalid/'),mode=' TargetMode="External"')}),'conteudo_ativo')
    def printer(self,size,name='word/printerSettings/printerSettings1.bin',payload=None):
        ct=types([('bin','application/vnd.openxmlformats-officedocument.wordprocessingml.printerSettings')])
        return fixture({'[Content_Types].xml':ct,name:payload if payload is not None else b'\x01'*size})
    def test_printer_settings_limits(self):
        c.inspect_docx(self.printer(3072),c.Budget()); c.inspect_docx(self.printer(65536),c.Budget())
        self.reject(self.printer(65537),'estrutura_invalida')
        for name in ('word/printerSettings/other.bin','word/printerSettings/printerSettings.bin','printerSettings/printerSettings1.bin','word/printerSettings/printerSettings1.bin.bin','word/a.bin'):
            self.reject(self.printer(10,name),'estrutura_invalida')
        self.reject(self.printer(0,payload=b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'),'conteudo_ativo')
        self.reject(fixture({'word/vbaProject.bin':b'x'}),'conteudo_ativo')
    def test_gif_and_refused_image_types(self):
        gif=lambda payload,mime='image/gif',ext='gif': fixture({'[Content_Types].xml':types([(ext,mime)]),f'word/media/a.{ext}':payload})
        c.inspect_docx(gif(b'GIF89a\x01\x00'),c.Budget()); c.inspect_docx(gif(b'GIF87a\x01\x00'),c.Budget())
        for payload in (b'GIF88a',b'\x89PNG\r\n\x1a\n',b'',b'xGIF89a'): self.reject(gif(payload),'estrutura_invalida')
        for mime,ext in (('image/x-emf','emf'),('image/x-wmf','wmf'),('image/svg+xml','svg'),('image/tiff','tiff'),('image/bmp','bmp'),('image/jpeg','gif')):
            self.reject(gif(b'GIF89a',mime,ext),'estrutura_invalida')
    def fields(self,body):
        return fixture(document=f'<w:document xmlns:w="{c.WORD}"><w:body>{body}</w:body></w:document>')
    def complex_field(self,*instr,separate=True,result='1'):
        run=lambda x: f'<w:r>{x}</w:r>'
        return (run('<w:fldChar w:fldCharType="begin" w:dirty="true" w:fldLock="1"/>')+''.join(run(f'<w:instrText xml:space="preserve">{html.escape(i,quote=False)}</w:instrText>') for i in instr)
            +(run('<w:fldChar w:fldCharType="separate"/>')+run(f'<w:t>{result}</w:t>') if separate else '')+run('<w:fldChar w:fldCharType="end"/>'))
    def test_allowed_fields(self):
        for instr in (' PAGE ',' PAGE \\* MERGEFORMAT ','page','NUMPAGES \\* Arabic','SECTIONPAGES','SECTION','TOC \\o "1-3" \\h \\z \\u','TOC \\o "1-3" \\h \\z \\t "Titulo,1"','TOC \\n 1-2',
                      'PAGEREF _Toc123 \\h','NOTEREF _Ref1 \\h','REF _Ref99 \\r \\h \\* MERGEFORMAT','SEQ Figura \\* ARABIC','SEQ Figura \\r 1','STYLEREF "Heading 1" \\n'):
            c.inspect_docx(self.fields(f'<w:p>{self.complex_field(instr)}</w:p>'),c.Budget())
            c.inspect_docx(self.fields(f'<w:p><w:fldSimple w:instr="{html.escape(instr)}"><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>'),c.Budget())
        c.inspect_docx(self.fields('<w:p>'+self.complex_field(' PAG','E ',' \\* MERGE','FORMAT ')+'</w:p>'),c.Budget())
        c.inspect_docx(self.fields('<w:p>'+self.complex_field(' PAGE ',separate=False)+'</w:p>'),c.Budget())
    def test_refused_fields(self):
        for instr in ('INCLUDETEXT "C:\\\\x.docx"','INCLUDEPICTURE "x"','LINK Excel.Sheet.12 x y','DDE a b c','DDEAUTO a b c','MACROBUTTON Run x','HYPERLINK "https://example.invalid/"',
                      'AUTOTEXT x','ASK a b','FILLIN x','IMPORT x','INCLUDE x','DATABASE x','EMBED Word.Document','FORMTEXT','QUOTE x','SET a b','DATE','TIME','',' ','PAGE \\* BOGUS','PAGE "x"',
                      'PAGE \\z','REF','REF a/b','REF a b','REF "a"','REF _x \\d "x"','REF _x \\f','PAGEREF https://x.invalid','TOC \\f "x"','TOC \\d "x"','TOC \\o','TOC \\o "../../x"',
                      'TOC \\t "a\\b"','TOC \\h http://x.invalid','SEQ','SEQ a b c','STYLEREF','PAGE "unterminated','PAGE\tX'):
            self.reject(self.fields(f'<w:p>{self.complex_field(instr)}</w:p>'),'conteudo_ativo')
            self.reject(self.fields(f'<w:p><w:fldSimple w:instr="{html.escape(instr)}"/></w:p>'),'conteudo_ativo')
        self.reject(self.fields('<w:p><w:fldSimple/></w:p>'),'conteudo_ativo')
        self.reject(self.fields('<w:p>'+self.complex_field(' INCL','UDE','TEXT "x" ')+'</w:p>'),'conteudo_ativo')
        self.reject(self.fields('<w:p>'+self.complex_field(' PAGE ',' INCLUDETEXT "x" ')+'</w:p>'),'conteudo_ativo')
        self.reject(self.fields('<w:p><w:r><w:delInstrText>PAGE</w:delInstrText></w:r></w:p>'),'conteudo_ativo')
    def test_field_structure_and_limits(self):
        run=lambda x: f'<w:r>{x}</w:r>'
        begin,sep,end=(run(f'<w:fldChar w:fldCharType="{t}"/>') for t in ('begin','separate','end'))
        instr=run('<w:instrText>PAGE</w:instrText>')
        for body in (instr,end,begin+instr,begin+instr+sep+sep+end,begin+instr+sep+end+end,begin+instr+sep+end+instr,begin+sep+end,begin+instr+sep+instr+end,run('<w:fldChar w:fldCharType="bogus"/>'),run('<w:fldChar/>')):
            self.reject(self.fields(f'<w:p>{body}</w:p>'))
        nest=lambda depth: (begin+instr+sep)*depth+end*depth
        c.inspect_docx(self.fields(f'<w:p>{nest(4)}</w:p>'),c.Budget())
        self.reject(self.fields(f'<w:p>{nest(5)}</w:p>'),'limite_documento')
        many=lambda n: ''.join(self.complex_field('PAGE') for _ in range(n))
        c.inspect_docx(self.fields(f'<w:p>{many(c.MAX_FIELDS)}</w:p>'),c.Budget())
        self.reject(self.fields(f'<w:p>{many(c.MAX_FIELDS+1)}</w:p>'),'limite_documento')
    def test_fields_do_not_reopen_other_active_content(self):
        field=self.complex_field('PAGE')
        for extra in ('<w:object/>','<w:altChunk/>','<w:control/>'): self.reject(self.fields(f'<w:p>{field}</w:p>{extra}'),'conteudo_ativo')
    def test_pdf_active_detection(self):
        self.assertTrue(c.active({'/Names':{'/JavaScript':[]}}));self.assertTrue(c.active({'/S':'/URI'}));self.assertFalse(c.active({'/Type':'/Page'}))
    def pdf_objects(self,open_action,catalog_extra=None,page_value=None,catalog_type='/Catalog'):
        catalog={'/Type':catalog_type,'/Pages':'2 0 R'}
        if open_action is not None: catalog['/OpenAction']=open_action
        catalog.update(catalog_extra or {})
        return {'obj:1 0 R':{'value':page_value if page_value is not None else {'/Type':'/Page'}},
                'obj:2 0 R':{'value':{'/Type':'/Pages','/Kids':['1 0 R'],'/Count':1}},
                'obj:3 0 R':{'value':{'/S':'/GoTo','/D':['1 0 R','/Fit']}},
                'obj:4 0 R':{'value':catalog},'trailer':{'value':{'/Root':'4 0 R'}}}
    def test_pdf_open_action_explicit_destination_only(self):
        for dest in (['1 0 R','/XYZ',None,None,0],['1 0 R','/Fit'],['1 0 R','/FitB'],['1 0 R','/FitH',12.5],['1 0 R','/FitV',None],
                     ['1 0 R','/FitBH',0],['1 0 R','/FitBV',0],['1 0 R','/FitR',0,0,10,10]):
            self.assertFalse(c.pdf_active(self.pdf_objects(dest)),dest)
        bad=[{'/S':'/JavaScript','/JS':'app.alert(1)'},'3 0 R','(texto)','nome',['1 0 R','/XYZ',None,0],['1 0 R','/Fit',0],
             ['1 0 R','/XYZ',None,None,'x'],['1 0 R','/XYZ',None,None,True],['1 0 R','/Bogus'],['3 0 R','/Fit'],['9 0 R','/Fit'],['1 0 R'],
             ['1 0 Z','/Fit'],['1 0 R','/FitR',0,0,10],[]]
        for dest in bad: self.assertTrue(c.pdf_active(self.pdf_objects(dest)),dest)
        self.assertTrue(c.pdf_active(self.pdf_objects(['1 0 R','/Fit'],page_value={'/Type':'/Pages'})))
        js=self.pdf_objects('3 0 R'); js['obj:3 0 R']={'value':{'/S':'/JavaScript','/JS':'x'}}; self.assertTrue(c.pdf_active(js))
    def test_pdf_open_action_outside_catalog_or_with_other_active_keys(self):
        self.assertTrue(c.pdf_active(self.pdf_objects(['1 0 R','/Fit'],catalog_type='/Pages')))
        objects=self.pdf_objects(None); objects['obj:5 0 R']={'value':{'/Type':'/Page','/OpenAction':['1 0 R','/Fit']}}
        self.assertTrue(c.pdf_active(objects))
        self.assertTrue(c.pdf_active({'trailer':{'value':{'/OpenAction':['1 0 R','/Fit']}}}))
        self.assertTrue(c.pdf_active(self.pdf_objects(['1 0 R','/Fit'],{'/AA':{'/O':'3 0 R'}})))
        self.assertTrue(c.pdf_active(self.pdf_objects(['1 0 R','/Fit'],{'/Names':{'/JavaScript':'3 0 R'}})))
        self.assertTrue(c.pdf_active(self.pdf_objects(['1 0 R','/Fit'],{'/URI':'x'})))
        self.assertFalse(c.pdf_active(self.pdf_objects(None)))
    @unittest.skipUnless(sys.platform=='linux','Linux descriptor semantics required')
    def test_regular_output_rejects_links_and_replacement(self):
        with tempfile.TemporaryDirectory() as directory:
            path=pathlib.Path(directory)/'document.pdf';path.write_bytes(b'%PDF-1.4\n%%EOF')
            link=pathlib.Path(directory)/'link.pdf';link.symlink_to(path)
            with self.assertRaises(OSError): c.read_regular(link)
            link.unlink();os.link(path,link)
            with self.assertRaises(c.Failure):c.read_regular(path)
            link.unlink()
            with self.assertRaises(c.Failure):
                with c.regular(path) as stream:
                    path.unlink();path.write_bytes(b'%PDF-different')
                    self.assertEqual(stream.read(),b'%PDF-1.4\n%%EOF')
    def test_frame(self):
        out=io.BytesIO(); head={'schema':1,'outcome':'transient','reason':'timeout'}; c.emit(head,stream=out)
        frame=out.getvalue(); self.assertTrue(frame.startswith(c.MAGIC)); n=struct.unpack('>I',frame[len(c.MAGIC):len(c.MAGIC)+4])[0]
        self.assertEqual(json.loads(frame[len(c.MAGIC)+4:]),head); self.assertEqual(len(frame),len(c.MAGIC)+4+n)
        self.assertNotEqual(len(frame[:-1]),len(c.MAGIC)+4+n)
        with self.assertRaises(ValueError): c.emit({'reason':'x'*4096},stream=io.BytesIO())
    @unittest.skipUnless(sys.platform=='linux','Linux process groups required')
    def test_orphan_descendant_is_killed_and_reaped(self):
        with tempfile.TemporaryDirectory() as directory:
            pidfile=str(pathlib.Path(directory)/'pid')
            program='import subprocess; p=subprocess.Popen(["/usr/bin/python3","-c","import time;time.sleep(30)"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);open('+repr(pidfile)+',"w").write(str(p.pid))'
            code,_=c.run(['/usr/bin/python3','-c',program],c.Budget(5));self.assertEqual(code,0)
            pid=int(pathlib.Path(pidfile).read_text())
            with self.assertRaises(ProcessLookupError):os.kill(pid,0)
    @unittest.skipUnless(sys.platform=='linux' and os.getpid()==1,'Dedicated Linux PID namespace required')
    def test_escaped_session_is_detected_killed_and_reaped(self):
        with tempfile.TemporaryDirectory() as directory:
            pidfile=str(pathlib.Path(directory)/'pid')
            program='import subprocess;p=subprocess.Popen(["/usr/bin/python3","-c","import time;time.sleep(30)"],start_new_session=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);open('+repr(pidfile)+',"w").write(str(p.pid))'
            code,_=c.run(['/usr/bin/python3','-c',program],c.Budget(5));self.assertEqual(code,0)
            pid=int(pathlib.Path(pidfile).read_text());os.kill(pid,0)
            c.quiesce(c.Budget(5))
            with self.assertRaises(ProcessLookupError):os.kill(pid,0)
    @unittest.skipUnless(sys.platform=='linux','Linux process groups required')
    def test_timeout_and_bounded_child_output(self):
        with self.assertRaises(c.Failure) as caught: c.run([sys.executable,'-c','import time; time.sleep(5)'],c.Budget(.05))
        self.assertEqual(caught.exception.reason,'timeout')
        with self.assertRaises(c.Failure): c.run([sys.executable,'-c','print("x"*100000)'],c.Budget(5),128)

if __name__=='__main__': unittest.main()
