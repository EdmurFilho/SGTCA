# Fixtures DOCX realistas (sinteticas, sem dados pessoais)

Convencao: `aceitar-*` deve ser aceito pelo filtro JS (`src/document-docx-inspection.js`) e por
`inspect_docx` (`infrastructure/document-conversion/converter.py`); `recusar-*` deve ser recusado por ambos.

- `aceitar-libreoffice-sem-link.docx`: gerado pelo LibreOffice a partir de HTML sintetico, sem hiperlinks.
- `aceitar-libreoffice-imagem-nota-sumario.docx`: gerado pelo LibreOffice (conversao de ODT plano sintetico) com imagem PNG, nota de rodape e sumario.
- `aceitar-modelo-word-basico.docx`: documento basico do modelo (template) do python-docx, que replica o pacote do Word (customXml, stylesWithEffects, thumbnail).
- `aceitar-python-docx-imagem-tabela-cabecalho-lista.docx`: python-docx com imagem PNG, tabela, cabecalho/rodape e lista numerada.
- `aceitar-python-docx-printersettings.docx`: modelo do python-docx acrescido manualmente de `word/printerSettings/printerSettings1.bin` (3 KB de bytes sinteticos), com relacionamento e content-type corretos.
- `recusar-libreoffice-com-link-externo.docx`: gerado pelo LibreOffice com hiperlink externo (`TargetMode="External"`); recusado por decisao de seguranca pendente.
- `aceitar-python-docx-campos-pagina-e-toc.docx`: python-docx com XML cru injetado: rodape com PAGE e NUMPAGES (campo complexo com instrucao partida em runs, e `fldSimple`) e um TOC complexo (`\o "1-3" \h \z \u`) com entrada PAGEREF.
- `recusar-campo-includetext.docx`, `recusar-campo-ddeauto.docx`, `recusar-campo-macrobutton.docx`, `recusar-campo-hyperlink.docx`, `recusar-campo-instrucao-partida.docx` (INCLUDETEXT partido em tres runs): python-docx com um campo fora da lista fechada. Sao recusados pelo conversor Python (`conteudo_ativo`); o filtro JS nao examina `instrText` e por isso os ACEITA (pre-filtro apenas estrutural). O teste JS documenta esse comportamento.
