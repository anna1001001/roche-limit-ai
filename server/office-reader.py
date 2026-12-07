import sys,json,base64,io,zipfile,xml.etree.ElementTree as ET
def read(payload):
 name=payload['name']; data=base64.b64decode(payload['data'],validate=True)
 if len(data)>40*1024*1024: raise ValueError('文件最多 40 MB。')
 z=zipfile.ZipFile(io.BytesIO(data)); infos=z.infolist()
 if len(infos)>3000 or sum(x.file_size for x in infos)>50*1024*1024: raise ValueError('解压后文件过大，请拆分文件。')
 def xml(path):
  raw=z.read(path)
  if b'<!DOCTYPE' in raw or b'<!ENTITY' in raw: raise ValueError('文件含不支持的 XML 声明。')
  return ET.fromstring(raw)
 lines=[]; warnings=[]
 if name.lower().endswith('.docx'):
  ns={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
  doc=xml('word/document.xml')
  if payload.get('memoryImport'):
   def content(node):
    tag=node.tag.split('}')[-1]
    if tag in ('del','moveFrom'):return '[修订删除：'+''.join(node.itertext())+']'
    if tag=='r':
     value=''.join(t.text or '' for t in node.findall('w:t',ns))
     if node.find('w:rPr/w:strike',ns) is not None:return '[删除线：'+value+']'
     return value
    if tag=='ins':return '[修订插入：'+''.join(content(n) for n in node)+']'
    return ''.join(content(n) for n in node)
   for p in doc.findall('.//w:p',ns):lines.append(content(p))
   if 'word/comments.xml' in z.namelist():
    lines.append('[以下为批注，不是对话正文]')
    for comment in xml('word/comments.xml'):lines.append('批注 '+comment.attrib.get('{'+ns['w']+'}id','')+': '+''.join(comment.itertext()))
  else:
   for p in doc.findall('.//w:p',ns):lines.append(''.join(t.text or '' for t in p.findall('.//w:t',ns)))
  warnings=['已提取正文与表格文字；未读取图片、批注、修订语义、页眉页脚及排版。']
 elif name.lower().endswith('.xlsx'):
  ns={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
  shared=[]
  if 'xl/sharedStrings.xml' in z.namelist():shared=[''.join(t.text or '' for t in si.findall('.//s:t',ns)) for si in xml('xl/sharedStrings.xml').findall('s:si',ns)]
  rel={r.attrib['Id']:r.attrib['Target'] for r in xml('xl/_rels/workbook.xml.rels') if r.attrib.get('TargetMode')!='External'}
  for sheet in xml('xl/workbook.xml').findall('s:sheets/s:sheet',ns):
   target=rel[sheet.attrib['{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id']]
   path=target.lstrip('/') if target.startswith('/') else 'xl/'+target
   if '..' in path:raise ValueError('不支持的工作表路径。')
   lines.append('工作表：'+sheet.attrib['name'])
   for row in xml(path).findall('.//s:sheetData/s:row',ns):
    cells=[]
    for c in row.findall('s:c',ns):
     v=c.find('s:v',ns);value=v.text if v is not None and v.text else ''
     if c.attrib.get('t')=='s':value=shared[int(value)] if value else ''
     elif c.attrib.get('t')=='inlineStr':value=''.join(t.text or '' for t in c.findall('.//s:t',ns))
     f=c.find('s:f',ns)
     if f is not None:value+=' [公式：'+(f.text or '')+'；缓存值可能不是最新结果]'
     if value:cells.append(c.attrib.get('r','')+'='+value)
    if cells:lines.append('\t'.join(cells))
  warnings=['已读取各工作表的非空单元格、公式及已有缓存值；不重新计算公式，日期可能显示为序列值；图表、图片和格式未解析。']
 else:raise ValueError('请选择 .docx 或 .xlsx；旧版 .doc/.xls 请另存为新版格式。')
 text='\n'.join(lines).strip()
 if not text:raise ValueError('文件中没有可提取文字，扫描图片请转为 PDF 或图片。')
 if payload.get('memoryImport') and name.lower().endswith('.docx'):warnings=['已提取正文、表格及批注，修订和删除线用标记保留；图片、页眉页脚未提取。含修改标记的事实需人工确认。']
 text='读取范围：'+' '.join(warnings)+'\n\n'+text
 limit=4000000 if payload.get('memoryImport') else 60000
 if len(text)>limit:raise ValueError('提取文字超过 '+str(limit)+' 字，请拆分文件；未截断发送。')
 return {'kind':'text','name':name+'.txt','text':text,'warnings':warnings}
try:print(json.dumps(read(json.load(sys.stdin)),ensure_ascii=False))
except Exception as e:print(json.dumps({'error':str(e)},ensure_ascii=False));sys.exit(1)
