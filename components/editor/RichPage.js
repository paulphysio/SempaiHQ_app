/*
 * The what-you-see page of the Writing Studio: a small editable web page (WebView on phones, an
 * iframe on the web app) that applies bold/italic/headings/colours… with the browser's own editing
 * commands. It sends back the chapter as LINES in the stored format (utils/richText), and its current
 * formatting (so the ribbon can light up Bold when the cursor is in bold text).
 *
 *   ref.run(command, value)  bold, italic, underline, strike, sup, sub, clear, undo, redo,
 *                            block (p|h2|h3|blockquote), align (left|center|right|justify),
 *                            bullet, number, color (#hex|''), highlight (#hex|''), size (2|3|4|5),
 *                            text (insert text), sceneBreak
 *   ref.setHtml(html)  ref.setFontSize(px)  ref.find(q)  ref.replaceSelection(q, r)  ref.focus()
 */
import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { Platform, View } from 'react-native';

let WebView = null;
if (Platform.OS !== 'web') {
  try { WebView = require('react-native-webview').WebView; } catch { WebView = null; }
}

const buildHtml = ({ text, muted, accent, bg, fontSize, placeholder }) => `<!doctype html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<style>
  html,body{margin:0;padding:0;background:${bg};}
  #ed{min-height:100vh;box-sizing:border-box;padding:4px 2px 40vh;outline:none;color:${text};
      font:${fontSize}px/1.65 -apple-system,Roboto,"Segoe UI",sans-serif;caret-color:${accent};
      -webkit-user-select:text;user-select:text;word-wrap:break-word;}
  #ed:empty:before{content:${JSON.stringify(placeholder)};color:${muted};white-space:pre-wrap;}
  #ed p,#ed div{margin:0 0 .85em}
  #ed h2{font-size:1.45em;line-height:1.25;margin:.6em 0 .5em;font-weight:800}
  #ed h3{font-size:1.2em;line-height:1.3;margin:.5em 0 .45em;font-weight:800}
  #ed blockquote{margin:0 0 .85em;padding:2px 0 2px 14px;border-left:3px solid ${accent};font-style:italic;opacity:.92}
  #ed mark{background:#FFE58A;color:#1b1b1b;border-radius:3px;padding:0 2px}
  #ed [style*="background-color"]{color:#1b1b1b}  /* highlighted words stay readable, like in the reader */
  ::selection{background:${accent}55}
</style></head><body>
<div id="ed" contenteditable="true" spellcheck="true" autocapitalize="sentences"></div>
<script>
(function(){
  var ed=document.getElementById('ed');
  var BASE=${JSON.stringify(text)};
  function post(m){ try{ if(window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(m)); else parent.postMessage(Object.assign({__sempaiEditor:true},m),'*'); }catch(e){} }
  function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
  function norm(c){ var d=document.createElement('div'); d.style.color=c; document.body.appendChild(d); var v=getComputedStyle(d).color; d.remove(); return v; }
  var BASE_RGB=norm(BASE);
  function exec(c,v){ try{ return document.execCommand(c,false,v===undefined?null:v); }catch(e){ return false; } }

  /* ---------- DOM → stored lines ---------- */
  function inline(n){
    if(n.nodeType===3) return esc(n.nodeValue.replace(/\\u00a0/g,' '));
    if(n.nodeType!==1) return '';
    if(n.tagName==='BR') return '<br>';
    var h=''; for(var i=0;i<n.childNodes.length;i++) h+=inline(n.childNodes[i]);
    if(!h) return '';
    var t=n.tagName, st=n.style||{};
    var wrap=function(tag){ h='<'+tag+'>'+h+'</'+tag+'>'; };
    if(t==='B'||t==='STRONG'||/bold|[6-9]00/.test(st.fontWeight||'')) wrap('b');
    if(t==='I'||t==='EM'||st.fontStyle==='italic') wrap('i');
    var deco=(st.textDecoration||'')+' '+(st.textDecorationLine||'');
    if(t==='U'||/underline/.test(deco)) wrap('u');
    if(t==='S'||t==='STRIKE'||t==='DEL'||/line-through/.test(deco)) wrap('s');
    if(t==='SUP') wrap('sup');
    if(t==='SUB') wrap('sub');
    if(t==='MARK') wrap('mark');
    var size=null;
    if(t==='FONT'){ var z={1:.75,2:.85,3:1,4:1.25,5:1.5,6:1.75,7:2}[n.getAttribute('size')]; if(z&&z!==1) size=z;
      var fc=n.getAttribute('color'); if(fc){ var r=norm(fc); if(r!==BASE_RGB) h='<span style="color:'+r+'">'+h+'</span>'; } }
    if(st.fontSize){ var f=parseFloat(st.fontSize); if(/em$/.test(st.fontSize)&&f!==1) size=f; }
    if(size) h='<span style="font-size:'+size+'em">'+h+'</span>';
    if(st.backgroundColor&&!/transparent|rgba\\(0, 0, 0, 0\\)/.test(st.backgroundColor)) h='<span style="background-color:'+st.backgroundColor+'">'+h+'</span>';
    if(st.color){ var c=norm(st.color); if(c!==BASE_RGB) h='<span style="color:'+c+'">'+h+'</span>'; }
    return h;
  }
  function lines(){
    var out=[];
    function blockLine(el,tag){
      var segs=[[]];
      for(var i=0;i<el.childNodes.length;i++){ var c=el.childNodes[i]; if(c.nodeType===1&&c.tagName==='BR') segs.push([]); else segs[segs.length-1].push(c); }
      var a=(el.style&&el.style.textAlign)||el.getAttribute&&el.getAttribute('align')||'';
      if(a==='start'||a==='left') a='';
      for(var s=0;s<segs.length;s++){
        var h=''; for(var j=0;j<segs[s].length;j++) h+=inline(segs[s][j]);
        if(!h.replace(/<[^>]+>/g,'').trim()) continue;
        var style=a?' style="text-align:'+a+'"':'';
        out.push(tag==='p'&&!style?h:'<'+(tag==='p'?'p':tag)+style+'>'+h+'</'+(tag==='p'?'p':tag)+'>');
      }
    }
    var pending=[];
    function flush(){ if(!pending.length) return; var d=document.createElement('p'); pending.forEach(function(n){d.appendChild(n.cloneNode(true));}); blockLine(d,'p'); pending=[]; }
    function walk(parent,inheritTag){
      for(var i=0;i<parent.childNodes.length;i++){
        var n=parent.childNodes[i];
        if(n.nodeType===1){
          var t=n.tagName;
          if(t==='P'||t==='DIV'){ flush(); var hasBlocks=n.querySelector&&n.querySelector('p,div,h1,h2,h3,h4,h5,h6,blockquote,ul,ol'); if(hasBlocks) walk(n,inheritTag); else blockLine(n,inheritTag||'p'); continue; }
          if(t==='H1'||t==='H2'){ flush(); blockLine(n,'h2'); continue; }
          if(/^H[3-6]$/.test(t)){ flush(); blockLine(n,'h3'); continue; }
          if(t==='BLOCKQUOTE'){ flush(); if(n.querySelector('p,div')) walk(n,'blockquote'); else blockLine(n,'blockquote'); continue; }
          if(t==='UL'||t==='OL'){ flush(); var k=0; for(var j=0;j<n.children.length;j++){ var li=n.children[j]; k++; var d=document.createElement('p'); d.appendChild(document.createTextNode(t==='UL'?'• ':(k+'. '))); while(li.firstChild) d.appendChild(li.firstChild); blockLine(d,'p'); } continue; }
          if(t==='BR'){ flush(); continue; }
        }
        pending.push(n);
      }
      flush();
    }
    walk(ed,null);
    return out;
  }

  /* ---------- send changes + current formatting ---------- */
  var tmr=null;
  function changed(){ clearTimeout(tmr); tmr=setTimeout(function(){ post({type:'change',lines:lines()}); },250); }
  function blockOf(){
    var s=window.getSelection(); if(!s||!s.rangeCount) return null;
    var n=s.anchorNode; while(n&&n!==ed){ if(n.nodeType===1&&/^(P|DIV|H1|H2|H3|H4|H5|H6|BLOCKQUOTE|LI)$/.test(n.tagName)) return n; n=n.parentNode; }
    return null;
  }
  function state(){
    var b=blockOf(), tag=b?b.tagName:'P', inQuote=false, n=b;
    while(n&&n!==ed){ if(n.tagName==='BLOCKQUOTE') inQuote=true; n=n.parentNode; }
    var align=b?(getComputedStyle(b).textAlign||'left'):'left'; if(align==='start') align='left';
    post({type:'state',b:document.queryCommandState('bold'),i:document.queryCommandState('italic'),u:document.queryCommandState('underline'),
      s:document.queryCommandState('strikeThrough'),sup:document.queryCommandState('superscript'),sub:document.queryCommandState('subscript'),
      block:inQuote?'blockquote':(tag==='H1'||tag==='H2')?'h2':/^H[3-6]$/.test(tag)?'h3':'p',align:align,
      canUndo:document.queryCommandEnabled('undo'),canRedo:document.queryCommandEnabled('redo')});
  }
  ed.addEventListener('input',function(){ changed(); state(); });
  document.addEventListener('selectionchange',function(){ state(); });
  ed.addEventListener('paste',function(e){ // paste words only — no foreign fonts/colours/junk
    e.preventDefault(); var t=(e.clipboardData||window.clipboardData).getData('text/plain')||'';
    exec('insertText',t.replace(/\\r\\n?/g,'\\n'));
  });

  function prefixBlock(p){
    var b=blockOf(); if(!b) { exec('insertText',p); return; }
    var r=document.createRange(); r.setStart(b,0); r.collapse(true);
    var s=window.getSelection(); s.removeAllRanges(); s.addRange(r); exec('insertText',p);
  }
  window.__ed={
    run:function(c,v){
      ed.focus();
      switch(c){
        case 'bold': exec('styleWithCSS',false); exec('bold'); break;
        case 'italic': exec('styleWithCSS',false); exec('italic'); break;
        case 'underline': exec('styleWithCSS',false); exec('underline'); break;
        case 'strike': exec('styleWithCSS',false); exec('strikeThrough'); break;
        case 'sup': exec('superscript'); break;
        case 'sub': exec('subscript'); break;
        case 'clear': exec('removeFormat'); exec('formatBlock','<p>'); exec('justifyLeft'); break;
        case 'undo': exec('undo'); break;
        case 'redo': exec('redo'); break;
        case 'block': exec('formatBlock','<'+v+'>'); break;
        case 'align': exec(v==='center'?'justifyCenter':v==='right'?'justifyRight':v==='justify'?'justifyFull':'justifyLeft'); break;
        case 'bullet': prefixBlock('• '); break;
        case 'number': prefixBlock('1. '); break;
        case 'color': exec('styleWithCSS',true); exec('foreColor',v||BASE); exec('styleWithCSS',false); break;
        case 'highlight': exec('styleWithCSS',true); exec('hiliteColor',v||'transparent'); exec('styleWithCSS',false); break;
        case 'size': exec('styleWithCSS',false); exec('fontSize',String(v||3)); break;
        case 'text': exec('insertText',v||''); break;
        case 'sceneBreak': exec('insertParagraph'); exec('formatBlock','<p>'); exec('insertText','✦ ✦ ✦'); exec('justifyCenter'); exec('insertParagraph'); exec('justifyLeft'); break;
      }
      changed(); state();
    },
    setHtml:function(h){ ed.innerHTML=h||''; changed(); state(); },
    setFontSize:function(px){ ed.style.fontSize=px+'px'; },
    find:function(q){ if(!q) return false; ed.focus(); var ok=window.find&&window.find(q,false,false,true); if(!ok){ var s=window.getSelection(); s.removeAllRanges(); var r=document.createRange(); r.setStart(ed,0); r.collapse(true); s.addRange(r); ok=window.find&&window.find(q,false,false,true);} return !!ok; },
    replaceSelection:function(q,r){ var s=window.getSelection(); if(s&&s.toString().toLowerCase()===String(q).toLowerCase()){ exec('insertText',r); changed(); return true; } return false; },
    focus:function(){ ed.focus(); }
  };
  post({type:'ready'});
})();
</script></body></html>`;

const RichPage = forwardRef(function RichPage({ initialHtml, colors, fontSize = 17, placeholder, onChange, onState, onReady, style }, ref) {
  const webRef = useRef(null);
  const frameRef = useRef(null);
  const ready = useRef(false);
  const queue = useRef([]);
  const pendingHtml = useRef(initialHtml);

  const html = useMemo(() => buildHtml({
    text: colors.textPrimary, muted: colors.textMuted, accent: colors.accent, bg: colors.bg, fontSize, placeholder: placeholder || '',
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [colors.textPrimary, colors.textMuted, colors.accent, colors.bg]);

  const callJs = (js) => {
    if (!ready.current) { queue.current.push(js); return; }
    if (Platform.OS === 'web') {
      try { const w = frameRef.current?.contentWindow; if (w?.__ed) (new w.Function('ed', `return ${js}`))(w.__ed); } catch {}
    } else {
      webRef.current?.injectJavaScript(`(function(ed){ try{ ${js}; }catch(e){} })(window.__ed); true;`);
    }
  };
  const call = (method, ...args) => callJs(`ed.${method}(${args.map((a) => JSON.stringify(a)).join(',')})`);

  useImperativeHandle(ref, () => ({
    run: (cmd, value) => call('run', cmd, value),
    setHtml: (h) => { pendingHtml.current = h; call('setHtml', h); },
    setFontSize: (px) => call('setFontSize', px),
    find: (q) => call('find', q),
    replaceSelection: (q, r) => call('replaceSelection', q, r),
    focus: () => call('focus'),
  }));

  const onMessage = (m) => {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'ready') {
      ready.current = true;
      call('setHtml', pendingHtml.current || '');
      call('setFontSize', fontSize);
      const q = queue.current; queue.current = [];
      q.forEach(callJs);
      onReady?.();
    } else if (m.type === 'change') onChange?.(m.lines || []);
    else if (m.type === 'state') onState?.(m);
  };

  useEffect(() => { if (ready.current) call('setFontSize', fontSize); /* eslint-disable-next-line */ }, [fontSize]);

  // web: messages from the iframe
  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    const h = (e) => { if (e?.data?.__sempaiEditor && e.source === frameRef.current?.contentWindow) onMessage(e.data); };
    window.addEventListener('message', h);
    return () => window.removeEventListener('message', h);
  });

  if (Platform.OS === 'web') {
    return (
      <View style={[{ flex: 1 }, style]}>
        {React.createElement('iframe', {
          ref: frameRef,
          srcDoc: html,
          title: 'Chapter editor',
          style: { border: 0, width: '100%', height: '100%', background: 'transparent', flex: 1 },
        })}
      </View>
    );
  }
  if (!WebView) return <View style={[{ flex: 1 }, style]} />;
  return (
    <WebView
      ref={webRef}
      source={{ html, baseUrl: 'https://sempaihq.com/' }}
      originWhitelist={['*']}
      onMessage={(e) => { try { onMessage(JSON.parse(e.nativeEvent.data)); } catch {} }}
      keyboardDisplayRequiresUserAction={false}
      hideKeyboardAccessoryView
      javaScriptEnabled
      domStorageEnabled={false}
      setSupportMultipleWindows={false}
      style={[{ flex: 1, backgroundColor: 'transparent' }, style]}
      containerStyle={{ backgroundColor: 'transparent' }}
      overScrollMode="never"
    />
  );
});

export default RichPage;
