        const API_BASE=window.location.origin;
        const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        const requestedProject=new URLSearchParams(window.location.search).get('project');
        let supabase,currentUserId,endpoint,readEndpoint,pollTimer,pendingMessage=null;
        const list=document.getElementById('messages'),errorBox=document.getElementById('error');
        const input=document.getElementById('message-input'),button=document.getElementById('send-button');
        const refreshButton=document.getElementById('refresh-button'),statusBox=document.getElementById('channel-status');
        const recentButton=document.getElementById('new-messages'),form=document.getElementById('message-form');
        const previousButton=document.getElementById('previous-button');
        let ready=false,sending=false,stopped=false,loading=null,starting=false,lastRendered=null;
        const history=new Map();
        const pendingAcknowledgements=new Set();
        let oldestCursor=null,newestId=null,channelId=null;

        function updateControls(){
            input.disabled=(!ready&&!stopped)||sending;
            input.readOnly=stopped;
            button.disabled=!ready||sending||stopped||!input.value.trim();
            button.textContent=sending?'Enviando…':'Enviar';
            refreshButton.disabled=starting||Boolean(loading)||sending||stopped;
            previousButton.disabled=starting||Boolean(loading)||sending||stopped;
            previousButton.hidden=!oldestCursor||stopped;
            document.getElementById('character-count').textContent=`${input.value.length} / 2000`;
        }

        function reportError(error){
            if([401,403,404].includes(error.status)){
                stopped=true;ready=false;clearTimeout(pollTimer);list.replaceChildren();lastRendered=null;recentButton.hidden=true;
                history.clear();pendingAcknowledgements.clear();oldestCursor=null;newestId=null;channelId=null;
                statusBox.textContent=error.status===401?'Sessão encerrada. Copie o texto antes de entrar novamente.':'Canal indisponível para esta conta.';
                document.getElementById('session-link').hidden=error.status!==401;
            }else{
                statusBox.textContent='Conexão interrompida. Tente atualizar o canal.';
                if(lastRendered===null){const empty=document.createElement('p');empty.className='muted';empty.textContent='O histórico não está disponível. Use Atualizar para tentar novamente.';list.replaceChildren(empty)}
            }
            errorBox.textContent=error.message;
            // O rascunho fica selecionável para cópia, sem persistência no dispositivo.
            updateControls();
        }

        async function request(url,options={}){
            const controller=new AbortController();
            const timeout=setTimeout(()=>controller.abort(),12000);
            try{
                const headers={...options.headers};
                if(supabase){
                    const {data,error}=await supabase.auth.getSession();
                    const session=data?.session;
                    if(error||!session?.access_token||(currentUserId&&session.user.id!==currentUserId))throw Object.assign(new Error('Sua sessão mudou ou expirou.'),{status:401});
                    headers.Authorization=`Bearer ${session.access_token}`;
                }
                const contextual = new URL(url, API_BASE);
                const response=await fetch(contextual.href,{...options,headers,signal:controller.signal,cache:'no-store'});
                const payload=await response.json().catch(()=>null);
                if(supabase){const {data}=await supabase.auth.getSession();if(!data?.session?.access_token||data.session.user?.id!==currentUserId)throw Object.assign(new Error('Sua sessão mudou ou expirou.'),{status:401});}
                if(!response.ok)throw Object.assign(new Error(payload?.error||'Não foi possível concluir a solicitação.'),{status:response.status});
                if(!payload)throw new Error('O servidor retornou uma resposta inválida. Tente novamente.');
                return payload;
            }catch(error){
                if(error.name==='AbortError')throw new Error('O servidor demorou a responder. Seu texto foi mantido; tente novamente.');
                if(error instanceof TypeError)throw new Error('Não foi possível conectar. Verifique sua conexão e tente novamente.');
                throw error;
            }finally{clearTimeout(timeout)}
        }

        function render(messages,{prepend=false}={}){
            const snapshot=JSON.stringify(messages);
            if(snapshot===lastRendered)return;
            const nearBottom=lastRendered===null||list.scrollHeight-list.scrollTop-list.clientHeight<100;
            const previousScroll=list.scrollTop;
            const previousHeight=list.scrollHeight;
            lastRendered=snapshot;
            list.replaceChildren();
            if(!messages.length){const empty=document.createElement('p');empty.className='muted';empty.textContent='Nenhuma mensagem ainda. Comece a conversa.';list.appendChild(empty);return}
            messages.forEach(message=>{const item=document.createElement('article');item.className=`message${message.enviado_por===currentUserId?' mine':''}`;const author=document.createElement('div');author.className='author';author.textContent=message.autor?.nome||(message.enviado_por===currentUserId?'Você':'Participante');const content=document.createElement('div');content.className='content';content.textContent=message.conteudo;const time=document.createElement('time');time.className='time';time.dateTime=message.criado_em;time.textContent=new Date(message.criado_em).toLocaleString('pt-BR');item.append(author,content,time);list.appendChild(item)});
            if(prepend){list.scrollTop=previousScroll+(list.scrollHeight-previousHeight)}
            else if(nearBottom){list.scrollTop=list.scrollHeight;recentButton.hidden=true}
            else{list.scrollTop=previousScroll;recentButton.hidden=false}
        }

        function validatePage(data,{before=null,after=null}={}){
            if(!data||!UUID.test(data.projeto?.id||'')||!Array.isArray(data.mensagens)||data.mensagens.length>30||!Number.isSafeInteger(data.nao_lidas)||data.nao_lidas<0)throw new Error('O servidor retornou um histórico inválido. Tente atualizar.');
            if((channelId&&data.projeto.id!==channelId)||(requestedProject!==null&&data.projeto.id!==requestedProject.toLowerCase()))throw new Error('O servidor retornou mensagens de outro projeto.');
            for(const key of ['cursor_anterior','cursor_posterior','limite_superior'])if(data[key]!==null&&!UUID.test(data[key]||''))throw new Error('O servidor retornou uma página inválida.');
            let order=0n;const ids=new Set();const orders=new Map([...history.values()].map(message=>[message.ordem_canal,message.id]));
            const boundary=history.get(before||after);
            for(const message of data.mensagens){
                if(!UUID.test(message?.id||'')||message.id_projeto!==data.projeto.id||typeof message.ordem_canal!=='string'||!/^[1-9][0-9]{0,18}$/.test(message.ordem_canal)||BigInt(message.ordem_canal)>9223372036854775807n
                    ||BigInt(message.ordem_canal)<=order||ids.has(message.id)||typeof message.conteudo!=='string'||!message.conteudo.length||typeof message.criado_em!=='string'||!Number.isFinite(Date.parse(message.criado_em)))throw new Error('O servidor retornou uma ordem inválida de mensagens.');
                const existing=history.get(message.id);if(existing&&existing.ordem_canal!==message.ordem_canal)throw new Error('O histórico mudou de ordem. Recarregue o canal.');
                if((orders.has(message.ordem_canal)&&orders.get(message.ordem_canal)!==message.id)
                    ||(boundary&&(before?BigInt(message.ordem_canal)>=BigInt(boundary.ordem_canal):BigInt(message.ordem_canal)<=BigInt(boundary.ordem_canal))))throw new Error('O servidor retornou mensagens fora da página solicitada.');
                order=BigInt(message.ordem_canal);ids.add(message.id);
            }
            if((data.cursor_anterior!==null&&data.cursor_anterior!==data.mensagens[0]?.id)||(data.cursor_posterior!==null&&data.cursor_posterior!==data.mensagens.at(-1)?.id))throw new Error('O servidor retornou um cursor inválido.');
            return data;
        }

        async function flushAcknowledgements(){
            while(pendingAcknowledgements.size&&!stopped){
                const ids=[...pendingAcknowledgements].slice(0,30);
                try{
                    await request(readEndpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message_ids:ids})});
                    if(stopped)return;
                    for(const id of ids)pendingAcknowledgements.delete(id);
                }catch(error){
                    if([401,403,404].includes(error.status))throw error;
                    statusBox.textContent='Mensagens carregadas. Não foi possível confirmar a leitura.';return;
                }
            }
        }

        function schedulePoll(){
            clearTimeout(pollTimer);
            if(!stopped)pollTimer=setTimeout(()=>{if(document.visibilityState==='visible'&&!sending)loadMessages();else schedulePoll()},20000);
        }

        async function loadMessages(older=false){
            if(stopped)return;
            if(loading){if(!older)return loading;await loading;if(stopped||!oldestCursor)return;return loadMessages(true);}
            if(older&&!oldestCursor)return;
            clearTimeout(pollTimer);list.setAttribute('aria-busy','true');refreshButton.disabled=true;
            loading=(async()=>{
                try{
                    await flushAcknowledgements();
                    let next=null;
                    do{
                        const url=new URL(endpoint,API_BASE);url.searchParams.set('limit','30');
                        if(older)url.searchParams.set('antes',oldestCursor);else if(newestId)url.searchParams.set('apos',newestId);
                        const payload=await request(url.href);
                        if(stopped)return;
                        const data=validatePage(payload.data,{before:url.searchParams.get('antes'),after:url.searchParams.get('apos')});
                        // Commit the page only after complete validation; failure preserves prior pages.
                        for(const message of data.mensagens)history.set(message.id,message);
                        channelId=data.projeto.id;
                        render([...history.values()].sort((a,b)=>BigInt(a.ordem_canal)<BigInt(b.ordem_canal)?-1:1),{prepend:older});ready=true;
                        if(older)oldestCursor=data.cursor_anterior;
                        else{
                            if(!newestId)oldestCursor=data.cursor_anterior;
                            if(data.mensagens.length)newestId=data.mensagens.at(-1).id;
                        }
                        if(!pendingMessage)errorBox.textContent='';
                        statusBox.textContent='Canal atualizado · Atualização automática a cada 20 segundos';
                        for(const message of data.mensagens)pendingAcknowledgements.add(message.id);
                        await flushAcknowledgements();
                        next=older?null:data.cursor_posterior;
                    }while(next&&!stopped);
                    if(pendingAcknowledgements.size)statusBox.textContent='Mensagens carregadas. Não foi possível confirmar a leitura.';
                    return true;
                }catch(error){reportError(error);return false}
                finally{list.setAttribute('aria-busy','false')}
            })();
            updateControls();
            try{return await loading}finally{loading=null;updateControls();schedulePoll()}
        }

        async function start(){
            if(starting)return;starting=true;updateControls();errorBox.textContent='';
            try{
                if(requestedProject!==null&&!UUID.test(requestedProject))throw Object.assign(new Error('O projeto informado é inválido.'),{status:400});
                if(!supabase){
                    // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis). Quem decide o acesso é o servidor.
                    if(!window.metis)throw Object.assign(new Error('Não foi possível iniciar o canal. Atualize para tentar de novo.'),{status:500});
                    let moldura=null;try{moldura=await window.metis.pronto}catch{/* menu indisponível: a página segue e o servidor responde */}
                    if(moldura?.semAcesso){statusBox.textContent='';return}
                    supabase=window.metis.cliente;
                    if(!supabase)throw Object.assign(new Error('Não foi possível iniciar o canal. Atualize para tentar de novo.'),{status:500});
                }
                const {data}=await supabase.auth.getSession();const session=data?.session;
                if(!session?.access_token)throw Object.assign(new Error('Entre novamente para acessar o canal.'),{status:401});
                currentUserId=session.user.id;
                supabase.auth.onAuthStateChange?.((event,next)=>{if(event==='SIGNED_OUT'||(currentUserId&&next?.user?.id&&next.user.id!==currentUserId))reportError(Object.assign(new Error('Sua sessão mudou ou expirou.'),{status:401}));});
                const modelUrl=new URL('/api/message-channel/model',API_BASE);
                if(requestedProject!==null)modelUrl.searchParams.set('project',requestedProject.toLowerCase());
                const modelPayload=await request(modelUrl.href);
                if(stopped)return;
                const model=modelPayload.data;
                if(!model||!UUID.test(model.projeto?.id||'')||model.projeto.id!==model.projeto.id.toLowerCase()
                    ||(requestedProject!==null&&model.projeto.id!==requestedProject.toLowerCase())
                    ||!Array.isArray(model.acoes)||model.acoes.length!==3||new Set(model.acoes).size!==3||['listar_mensagens','confirmar_leitura','enviar_mensagem'].some(action=>!model.acoes.includes(action))
                    ||!model.retorno||!['/teacher',`/project?project=${model.projeto.id}`].includes(model.retorno.href)
                    ||typeof model.retorno.rotulo!=='string'||!model.retorno.rotulo.trim()||model.retorno.rotulo.length>100
                    ||model.limites?.pagina!==30||model.limites.confirmacao!==50||model.limites.conteudo!==2000)throw new Error('O servidor retornou um modelo de canal inválido. Tente atualizar.');
                channelId=model.projeto.id;
                endpoint=`${API_BASE}/api/message-channel/${channelId}/messages`;
                readEndpoint=`${API_BASE}/api/message-channel/${channelId}/read`;
                const back=document.getElementById('back-link');back.href=model.retorno.href;back.textContent=model.retorno.rotulo;
                await loadMessages();
            }catch(error){list.setAttribute('aria-busy','false');reportError(error)}
            finally{starting=false;updateControls()}
        }

        form.addEventListener('submit',async event=>{
            event.preventDefault();const content=input.value.trim();
            if(!ready||sending||stopped||!content)return;
            if(!pendingMessage||pendingMessage.content!==content)pendingMessage={id:crypto.randomUUID(),content};
            sending=true;clearTimeout(pollTimer);errorBox.textContent='';updateControls();
            try{
                if(loading)await loading;
                if(stopped)return;
                const payload=await request(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_request_id:pendingMessage.id,conteudo:content})});
                if(stopped)return;
                if(!payload.data?.mensagem?.id)throw new Error('Não foi possível confirmar o envio. Tente novamente com o mesmo texto.');
                pendingMessage=null;input.value='';
                const updated=await loadMessages();
                if(updated){statusBox.textContent='Mensagem enviada · Canal atualizado';list.scrollTop=list.scrollHeight;recentButton.hidden=true}
                else if(!stopped)errorBox.textContent='Mensagem enviada, mas o histórico não pôde ser atualizado. Clique em Atualizar.';
            }catch(error){reportError(error)}
            finally{sending=false;updateControls();input.focus();schedulePoll()}
        });
        input.addEventListener('input',updateControls);
        input.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();if(!button.disabled)form.requestSubmit()}});
        refreshButton.addEventListener('click',()=>{errorBox.textContent='';if(endpoint)loadMessages();else start()});
        previousButton.addEventListener('click',()=>loadMessages(true));
        recentButton.addEventListener('click',()=>{list.scrollTop=list.scrollHeight;recentButton.hidden=true;list.focus()});
        list.addEventListener('scroll',()=>{if(list.scrollHeight-list.scrollTop-list.clientHeight<100)recentButton.hidden=true});
        document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&endpoint&&!stopped&&!sending)loadMessages()});
        window.addEventListener('online',()=>{if(endpoint&&!stopped&&!sending)loadMessages()});
        window.addEventListener('beforeunload',event=>{if(input.value.trim()){event.preventDefault();event.returnValue=''}});
        window.addEventListener('pagehide',()=>clearTimeout(pollTimer));
        window.addEventListener('pageshow',event=>{if(event.persisted&&endpoint&&!stopped&&!sending)loadMessages()});
        start();
