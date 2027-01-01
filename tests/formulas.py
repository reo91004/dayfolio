"""Formulas between $ signs: in the text box, in what is read, beside a paper, copied and printed."""
import os,subprocess,sys,tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

webkit=os.environ.get('BROWSER_ENGINE')=='webkit'
with tempfile.TemporaryDirectory() as tmp,sync_playwright() as api:
  tmp=Path(tmp);app=subprocess.Popen([os.environ['DAYFOLIO_BIN'],'--no-open'],env={**os.environ,'DAYFOLIO_HOME':str(tmp/'data')},stdout=subprocess.PIPE)
  try:
    browser=api.webkit.launch() if webkit else api.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--no-zygote','--disable-dev-shm-usage'])
    p=browser.new_page(viewport=dict(width=1280,height=900),locale='ko-KR');p.set_default_timeout(16000)
    errors=[];p.on('pageerror',lambda e:errors.append(str(e)));asked=[];p.on('request',lambda r:asked.append(r.url))
    p.goto(app.stdout.readline().decode().strip());box=p.locator('#work .cm-content');box.wait_for();k=p.keyboard;mod='ControlOrMeta+'
    def shot(name):
      if os.getenv('SHOTS'):p.wait_for_timeout(300);p.screenshot(path=os.environ['SHOTS']+f'/{name}.png')
    def until(js):
      for _ in range(100):
        if p.evaluate(js):return
        p.wait_for_timeout(100)
      raise AssertionError((sys._getframe(1).f_lineno,js))
    def start(s=''):
      p.evaluate("s=>{const e=$('#work');e.value=s;e.dispatchEvent(new Event('input',{bubbles:true}))}",s);box.click();k.press(mod+'End')
    def text(want):
      got=p.evaluate("$('#work').value");assert got==want,(sys._getframe(1).f_lineno,got,want)
    drawn="[...document.querySelectorAll('#work tex-math')].map(e=>e.querySelector('.katex')?e.firstChild.textContent:'')"

    # What is a formula, and what only has such signs
    formula=lambda s:p.evaluate("s=>{const d=document.createElement('div');d.innerHTML=md(s);return [...d.querySelectorAll('tex-math')].map(e=>e.textContent)}",s)
    for s,want in (('값 $x^2$는 크다',['$x^2$']),('$a$와 $b$, $c$.',['$a$','$b$','$c$']),('$$E=mc^2$$',['$$E=mc^2$$']),('$$\nx\n+y\n$$\n끝',['$$\nx\n+y\n$$']),('$$\\begin{aligned}\nx&=1\n\\end{aligned}$$',['$$\\begin{aligned}\nx&=1\n\\end{aligned}$$']),
      ('$$E=mc^2\n$$',['$$E=mc^2\n$$']),('값 $$x$$ 끝',['$$x$$']),('상태 $|\\psi\\rangle$',['$|\\psi\\rangle$']),('> $$\n> a > b\n> $$',['$$\n a > b\n $$']),('- 항목 $n$',['$n$']),('| $a$ | b |\n|---|---|\n| $\\alpha$ | 2 |',['$a$','$\\alpha$']),('# 제목 $n$\n**굵게 $m$**',['$n$','$m$']),(r'$a*b*c$ $\$5$ $x_1$',['$a*b*c$',r'$\$5$','$x_1$']),
      ('$HOME/$USER',[]),('$5와 $10',[]),('$5-$6',[]),('US$5, US$6',[]),('`$x$`',[]),('```\n$x$\n```',[]),(r'\$x$',[]),('$ x $',[]),('$$',[]),('$$\nx',[]),('$$\nx\n\n$$',[]),("awk '{print $1}' a | awk '{print $2}'",[]),('/[a-z]$/ 또는 /[0-9]$/',[]),('[a-z]$|[0-9]$',[]),('echo $$; echo $$',[]),('$PATH:$HOME',[]),('$$$ 비싸다',[]),('$$$$',[])):
      assert formula(s)==want,(s,formula(s))
    for js,want in (("md('$$\\nx\\n**y**')",'<p>$$<br>x<br>**y**</p>'),("md('$<b>$')",'<p><tex-math>$&lt;b&gt;$</tex-math></p>'),("plainText('값 $x^2$')",'값 $x^2$')):
      got=p.evaluate(js);assert got==want,(got,want)
    pair=r'\(\frac{x_i^2}{n}\)'
    matrix=r'\['+'\n'+r'\begin{pmatrix}a & b \\ c & d\end{pmatrix}'+'\n'+r'\]'
    assert formula('평균 '+pair+'와 '+r'\[x^2\]')==[pair,r'\[x^2\]']
    assert formula(matrix)==[matrix] and not formula(matrix[:-2])
    assert not formula(chr(96)+pair+chr(96)+'\n\n~~~\n'+matrix+'\n~~~')
    assert not any('katex' in u for u in asked),'KaTeX loads with the first formula only'

    # Writing. The source shows while the cursor is at it, and the keys and a click lead into it. After a Hangul syllable, which may not be done, it waits for the next key.
    start();k.type('넓이 $\\pi r^2$');assert box.inner_text()=='넓이 $\\pi r^2$';k.type(' 이다.');until(drawn+".join()==='$\\\\pi r^2$'")
    for _ in range(4):k.press('ArrowLeft')
    assert p.locator('#work tex-math').count()==0;k.press('ArrowLeft');k.press('Backspace');k.type('3');text('넓이 $\\pi r^3$ 이다.');k.press('Home');until(drawn+".join()==='$\\\\pi r^3$'")
    p.locator('#work tex-math').click();assert p.locator('#work tex-math').count()==0;k.type('2');text('넓이 $2\\pi r^3$ 이다.')
    start('$$\n\\sum_{i=1}^{n} x_i\n$$\n끝');until(drawn+".length===1");assert p.evaluate("$('#work tex-math').matches('.display')&&!!$('#work .katex-display')");shot('formula-box')
    k.press('ArrowUp');assert p.locator('#work .mdCode').count()==3 and p.locator('#work tex-math').count()==0
    p.evaluate("()=>{window.slow=()=>{const t=performance.now();while(performance.now()-t<80);};$('#work').addEventListener('beforeinput',slow)}")
    start('가나\n다라 $x^2$ 끝');until(drawn+".length===1");k.press(mod+'Home');k.press('Shift+ArrowDown');k.type('마');text('마다라 $x^2$ 끝');p.evaluate("$('#work').removeEventListener('beforeinput',slow)")
    # In a quote and in an item it stands beside their marks.
    for s in ('> $$\n> x\n> $$\n끝','- $$\n  x\n  $$\n끝','- 가\n  $$x$$\n끝'):start(s);until(drawn+".join('').includes('x')");assert p.locator('#work .mdCode').count()==0 and '$$' not in ''.join(p.locator('#work .cm-line').evaluate_all("l=>l.map(e=>{const c=e.cloneNode(true);c.querySelectorAll('tex-math').forEach(x=>x.remove());return c.textContent})")),s
    start('> $$\n> \\frac{a}{b}\n> $$\n\n- $$\n  \\sum_i x_i\n  $$\n- 다음\n\n끝');until(drawn+".length===2");shot('formula-inside')
    # What KaTeX cannot read stays as it was written, and so does what has no end yet.
    start('$\\frac{1}$ 끝\n$$\n**가**');k.press(mod+'Home');k.press('ArrowRight');k.press(mod+'End');until("$('#work tex-math')?.done");assert p.locator('#work tex-math').inner_text()=='$\\frac{1}$' and p.locator('#work .mdB').count()==0

    # Reading, as in an answer: chosen and copied it is its source, and the marks of an index in it are left alone.
    p.evaluate("s=>{const d=document.createElement('div');d.id='answer';d.style.cssText='position:fixed;inset:60px 60px auto;z-index:99;background:#fff;padding:20px';d.innerHTML=aiMessage({role:'reply',text:s},0,9);document.body.append(d)}",'오차는 $e_{i} \\sim \\chi$이고 (p. 3) 다음과 같다.\n\n$$\n\\mathbf{b} = \\mathbf{A}\\mathbf{s} + \\mathbf{e} \\pmod q\n$$\n\n따라서 $\\frac{a}{b}$이다.')
    until("document.querySelectorAll('#answer .katex').length===3");shot('formula-answer')
    chosen=p.evaluate("()=>{document.activeElement.blur();getSelection().selectAllChildren($('#answer .md'));return getSelection().toString()}");assert '오차는 $e_{i} \\sim \\chi$' in chosen and '\\mathbf{A}' in chosen and chosen.count('sim')==1,chosen
    if not webkit: # there it would be the clipboard of the computer
      p.context.grant_permissions(['clipboard-read','clipboard-write']);chosen=p.evaluate("()=>{document.activeElement.blur();getSelection().selectAllChildren($('#answer .md'));document.execCommand('copy');return navigator.clipboard.readText()}").replace('\r\n','\n') # as Windows has it
      assert '오차는 $e_{i} \\sim \\chi$이고' in chosen and '$$\n\\mathbf{b} = \\mathbf{A}' in chosen and chosen.strip().endswith('따라서 $\\frac{a}{b}$이다.'),chosen
      until("!$('.sources')")
    p.evaluate("()=>{getSelection().removeAllRanges();$('#answer').remove()}")
    p.evaluate("s=>{const d=document.createElement('div');d.id='latex';d.innerHTML=aiMessage({role:'reply',text:s},0,9);document.body.append(d)}",pair+'\n\n'+matrix)
    until("document.querySelectorAll('#latex .katex').length===2")
    assert p.locator('#latex .katex-display').count()==1 and p.locator('#latex tex-math > .marks').all_text_contents()==[pair,matrix]
    p.evaluate("$('#latex').remove()")
    # A formula of others cannot reach out of its place or call for anything.
    p.evaluate("()=>{const d=document.createElement('div');d.id='bad';d.innerHTML=md('$\\\\rule{9999em}{9999em}$ $\\\\href{javascript:alert(1)}{x}$ $\\\\includegraphics{https://a.test/x.png}$');document.body.append(d)}")
    assert p.evaluate("[$('#bad').querySelectorAll('a,img').length,$('#bad .texShown').getBoundingClientRect().height<900]")==[0,True] and not any('a.test' in u for u in asked);p.evaluate("$('#bad').remove()")

    # A report is printed with its formulas drawn and their fonts there.
    p.evaluate("()=>{window.print=()=>window.printed=[$('#printing').querySelectorAll('.katex').length,[...document.fonts].filter(f=>f.family.includes('KaTeX')&&f.status!=='loaded').length]}")
    p.evaluate("printReport('# 보고\\n값 $x$')");until("window.printed");assert p.evaluate("printed")==[1,0],p.evaluate("printed")
    assert not errors,errors
  finally:app.terminate()
print('Formulas: text box, reading, copying, printing OK')
