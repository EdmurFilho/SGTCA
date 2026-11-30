        const API_BASE=window.location.origin;
        const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        let requestedProject=new URLSearchParams(window.location.search).get('project');
        let supabase,currentUserId,endpoint,readEndpoint,pollTimer,pendingMessage=null;
        const list=document.getElementById('messages'),errorBox=document.getElementById('error');
        const input=document.getElementById('message-input'),button=document.getElementById('send-button');
        const refreshButton=document.getElementById('refresh-button'),statusBox=document.getElementById('channel-status');
        const recentButton=document.getElementById('new-messages'),form=document.getElementById('message-form');
        const previousButton=document.getElementById('previous-button'),liveBox=document.getElementById('new-message-live');
        const headName=document.getElementById('head-name'),convName=document.getElementById('conversation-name'),convAvatar=document.getElementById('conversation-avatar');
        const convTime=document.getElementById('conversation-time'),convPreview=document.getElementById('conversation-preview'),counter=document.getElementById('character-count');
        const DEFAULT_NAME='Orientação do projeto',NEAR_LIMIT=1800,MAX_INPUT=160,BOTTOM_GAP=100;
        let ready=false,sending=false,stopped=false,loading=null,starting=false,lastRendered=null,semConversa=false;
        let stickBottom=false,cooldownUntil=0,cooldownTimer=null;
        const seenIds=new Set();
        const history=new Map();
        const pendingAcknowledgements=new Set();
        let oldestCursor=null,newestId=null,channelId=null;
        // UI-MENSAGENS-2: lista de conversas (GET /api/message-channel/channels, migração 124). Nomes, temas e trechos entram só por textContent.
        const layout=document.getElementById('messages-layout'),listBox=document.getElementById('conversation-list'),currentItem=document.getElementById('conversation-current');
        const moreButton=document.getElementById('channels-more'),noteBox=document.getElementById('conversation-note'),headTopic=document.getElementById('head-topic'),listBack=document.getElementById('list-back');
        const PAGE_PATH=window.location.pathname||'/messages',CHANNEL_PAGE=30;
        let channels=[],channelsCursor=null,channelsLoading=null,listLoaded=false,listTimer=null,listSnapshot=null,role=null;
        let channelDenied=false,authWatched=false,activeInfo=null,activeInfoFor=null,activeSummary=null,messageName=null,sessionEnded=false,switching=false,targetProject=null,opening=null;
        const drafts=new Map();
        // Celular (mesmo ponto de corte do CSS): com a lista na tela a conversa fica escondida atrás. Nesse estado ela não
        // confirma leitura, não se atualiza e não zera o selo; ao voltar para a conversa, atualiza e confirma.
        const hiddenBehind=()=>Boolean(layout&&!semConversa&&layout.getAttribute('data-view')==='lista'&&window.matchMedia?.('(max-width: 860px)')?.matches);
        layout?.setAttribute('data-view',requestedProject?'conversa':'lista');

        // Apresentação: datas agrupadas por dia (fuso do navegador), iniciais e estados vazios. Só formatação, sem dados novos.
        function initials(name){const parts=String(name||'').trim().split(/\s+/).filter(Boolean);if(!parts.length)return 'M';return ((parts[0][0]||'')+(parts.length>1?parts[parts.length-1][0]:'')).toUpperCase()}
        function dayKey(date){return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`}
        function dayLabel(date,now){
            if(dayKey(date)===dayKey(now))return 'Hoje';
            const yesterday=new Date(now);yesterday.setDate(yesterday.getDate()-1);
            if(dayKey(date)===dayKey(yesterday))return 'Ontem';
            const options={weekday:'long',day:'numeric',month:'long'};if(date.getFullYear()!==now.getFullYear())options.year='numeric';
            const text=date.toLocaleDateString('pt-BR',options);return text.charAt(0).toUpperCase()+text.slice(1);
        }
        const hourLabel=date=>date.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'});
        function emptyState(title,text){
            const box=document.createElement('div');box.className='empty msg-vazio';
            const mark=document.createElement('div');mark.className='empty__mark';for(let i=0;i<3;i++)mark.appendChild(document.createElement('i'));
            const heading=document.createElement('h3');heading.textContent=title;const body=document.createElement('p');body.textContent=text;
            box.append(mark,heading,body);return box;
        }
        const distanceToEnd=()=>list.scrollHeight-list.scrollTop-list.clientHeight;
        function autosize(){
            if(!input.style)return;
            const atEnd=distanceToEnd()<BOTTOM_GAP;
            input.style.height='auto';input.style.height=`${Math.min(input.scrollHeight||0,MAX_INPUT)}px`;
            if(atEnd)list.scrollTop=list.scrollHeight;
        }
        const displayName=()=>messageName||activeInfo?.contraparte?.nome||DEFAULT_NAME;
        function shortLabel(when,now){
            if(dayKey(when)===dayKey(now))return hourLabel(when);
            const yesterday=new Date(now);yesterday.setDate(yesterday.getDate()-1);
            return dayKey(when)===dayKey(yesterday)?'Ontem':when.toLocaleDateString('pt-BR',{day:'numeric',month:'short'});
        }
        function updateHead(){
            const name=displayName();headName.textContent=convName.textContent=name;convAvatar.textContent=initials(name===DEFAULT_NAME?'':name);
            const topic=activeInfo?.projeto?.tema||'';headTopic.textContent=topic;
            if(topic)headTopic.setAttribute('title',topic);else headTopic.removeAttribute?.('title');
        }
        function updateConversation(messages,now){
            const other=[...messages].reverse().find(message=>message.enviado_por!==currentUserId&&message.autor?.nome);
            messageName=other?.autor?.nome||null;const last=messages[messages.length-1];
            updateHead();
            activeSummary=last?{trecho:String(last.conteudo).replace(/\s+/g,' ').trim().slice(0,80),em:last.criado_em,minha:last.enviado_por===currentUserId}:null;
            renderChannels();
            if(!last){convPreview.textContent='Nenhuma mensagem ainda.';convTime.textContent='';return}
            const when=new Date(last.criado_em);
            convPreview.textContent=`${last.enviado_por===currentUserId?'Você: ':''}${last.conteudo}`;
            convTime.textContent=dayKey(when)===dayKey(now)?hourLabel(when):when.toLocaleDateString('pt-BR',{day:'numeric',month:'short'});
        }

        // Lista de conversas. Cada item é um link (abre em outra aba com Ctrl/Cmd); o clique simples troca a conversa sem recarregar.
        function focusItem(id){const anchor=[...listBox.children].map(li=>li.children?.[0]).find(a=>a?.getAttribute?.('data-project')===id);anchor?.focus?.();return Boolean(anchor)}
        function moveFocus(event,anchor){
            const anchors=[...listBox.children].map(li=>li.children[0]).filter(Boolean);const index=anchors.indexOf(anchor);
            const target={ArrowDown:index+1,ArrowUp:index-1,Home:0,End:anchors.length-1}[event.key];
            if(target===undefined||!anchors.length)return;
            event.preventDefault();anchors[Math.max(0,Math.min(anchors.length-1,target))].focus();
        }
        function renderChannels(){
            if(!listBox)return;
            const now=new Date();
            const rows=channels.map(item=>{
                const id=item.projeto.id,active=id===channelId;
                const summary=active&&ready&&!hiddenBehind()?activeSummary:item.ultima_mensagem;
                return {id,active,name:item.contraparte?.nome||DEFAULT_NAME,topic:item.projeto.tema||'',summary,unread:active&&ready&&!hiddenBehind()?0:item.nao_lidas};
            });
            const snapshot=JSON.stringify([rows,dayKey(now)]);
            currentItem.hidden=semConversa||(listLoaded&&!channelId)||rows.some(row=>row.active);
            if(snapshot===listSnapshot)return;
            listSnapshot=snapshot;
            const focused=document.activeElement?.getAttribute?.('data-project')||null;
            listBox.replaceChildren(...rows.map(row=>{
                const li=document.createElement('li'),a=document.createElement('a');
                a.className=`msgitem msg__conv${row.unread>0?' tem-novas':''}`;a.href=`${PAGE_PATH}?project=${row.id}`;a.setAttribute('data-project',row.id);
                if(row.active)a.setAttribute('aria-current','page');
                const avatar=document.createElement('span');avatar.className='avatar';avatar.setAttribute('aria-hidden','true');avatar.textContent=initials(row.name===DEFAULT_NAME?'':row.name);
                const body=document.createElement('div'),top=document.createElement('div');top.className='msgitem__top';
                const name=document.createElement('strong');name.textContent=row.name;
                const time=document.createElement('span');time.className='msgitem__t muted num';
                if(row.summary){const when=new Date(row.summary.em);time.textContent=shortLabel(when,now);time.setAttribute('title',when.toLocaleString('pt-BR'))}
                top.append(name,time);
                if(row.unread>0){
                    const badge=document.createElement('span');badge.className='msg__selo num';badge.setAttribute('aria-hidden','true');badge.textContent=row.unread>99?'99+':String(row.unread);
                    const spoken=document.createElement('span');spoken.className='sr-only';spoken.textContent=row.unread===1?', 1 mensagem não lida':`, ${row.unread} mensagens não lidas`;
                    top.append(badge,spoken);
                }
                const topic=document.createElement('span');topic.className='msg__tema-item';topic.textContent=row.topic||'Tema ainda não definido';
                if(row.topic)topic.setAttribute('title',row.topic);
                const preview=document.createElement('p');preview.className='msgitem__txt';
                preview.textContent=row.summary?`${row.summary.minha?'Você: ':''}${row.summary.trecho}`:'Nenhuma mensagem ainda.';
                body.append(top,topic,preview);a.append(avatar,body);
                a.addEventListener('click',event=>{if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||(event.button??0)!==0)return;event.preventDefault();openConversation(row.id)});
                a.addEventListener('keydown',event=>moveFocus(event,a));
                li.appendChild(a);return li;
            }));
            if(focused)focusItem(focused);
        }
        function validChannels(data){
            const fail=()=>{throw new Error('A lista de conversas veio em formato inesperado.')};
            if(!data||!Array.isArray(data.canais)||data.canais.length>50||!(data.proximo_cursor===null||(typeof data.proximo_cursor==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(data.proximo_cursor))))fail();
            const seen=new Set();
            for(const item of data.canais){
                const last=item?.ultima_mensagem;
                if(!UUID.test(item?.projeto?.id||'')||item.projeto.id!==item.projeto.id.toLowerCase()||seen.has(item.projeto.id)||!(item.projeto.tema===null||typeof item.projeto.tema==='string')
                    ||!(item.contraparte?.nome===null||typeof item.contraparte?.nome==='string')||!Number.isSafeInteger(item.nao_lidas)||item.nao_lidas<0
                    ||!(last===null||(typeof last?.trecho==='string'&&typeof last.em==='string'&&Number.isFinite(Date.parse(last.em))&&typeof last.minha==='boolean')))fail();
                seen.add(item.projeto.id);
            }
            return data;
        }
        // Tema e nome da conversa aberta quando ela não está na página da lista já carregada (o mesmo endpoint, filtrado).
        async function ensureActiveInfo(){
            if(!channelId){activeInfo=null;return}
            const listed=channels.find(item=>item.projeto.id===channelId);
            if(listed){activeInfo=listed;activeInfoFor=channelId;return}
            if(activeInfoFor===channelId||!listLoaded)return;
            const asked=channelId;activeInfoFor=asked;
            try{
                const url=new URL('/api/message-channel/channels',API_BASE);url.searchParams.set('project',asked);
                const data=validChannels((await request(url.href)).data);
                if(channelId===asked)activeInfo=data.canais.find(item=>item.projeto.id===asked)||null;
            }catch{/* sem tema: a barra mostra só o nome */}
        }
        function scheduleList(){
            clearTimeout(listTimer);
            // Com a conversa aberta, a lista anda junto com a atualização de 20 s das mensagens; sem conversa, tem o próprio relógio de 20 s.
            if(sessionEnded||channelDenied||!supabase||(endpoint&&!stopped))return;
            listTimer=setTimeout(()=>{if(document.visibilityState==='visible')loadChannels();else scheduleList()},20000);
        }
        async function loadChannels({more=false}={}){
            if(!supabase||sessionEnded||!listBox)return;
            if(channelsLoading){if(!more)return channelsLoading;await channelsLoading;}
            if(more&&!channelsCursor)return;
            clearTimeout(listTimer);moreButton.disabled=true;
            channelsLoading=(async()=>{
                try{
                    const url=new URL('/api/message-channel/channels',API_BASE);
                    if(more){url.searchParams.set('limit',String(CHANNEL_PAGE));url.searchParams.set('cursor',channelsCursor)}
                    else url.searchParams.set('limit',String(Math.min(50,Math.max(CHANNEL_PAGE,channels.length))));
                    const data=validChannels((await request(url.href)).data);
                    if(sessionEnded)return;
                    if(more){const known=new Set(channels.map(item=>item.projeto.id));channels=[...channels,...data.canais.filter(item=>!known.has(item.projeto.id))];channelsCursor=data.proximo_cursor}
                    else{
                        // Atualização: a primeira página vem de novo; páginas além dela (só acima de 50 conversas) ficam como estavam.
                        const fresh=new Set(data.canais.map(item=>item.projeto.id));const kept=data.proximo_cursor?channels.slice(data.canais.length).filter(item=>!fresh.has(item.projeto.id)):[];
                        channels=[...data.canais,...kept];if(!kept.length)channelsCursor=data.proximo_cursor;
                    }
                    listLoaded=true;
                    noteBox.textContent=channels.length?'':(role==='professor'?'Nenhum orientando com conversa por enquanto.':'Nenhuma conversa disponível por enquanto.');
                    await ensureActiveInfo();updateHead();renderChannels();
                }catch(error){
                    if(error.status===401){reportError(error);return}
                    noteBox.textContent=error.status===429?'Muitas consultas à lista. Ela volta a atualizar sozinha em instantes.':'Não foi possível atualizar a lista de conversas. Ela tenta de novo sozinha.';
                }finally{listBox.setAttribute('aria-busy','false');moreButton.hidden=!channelsCursor;moreButton.disabled=false}
            })();
            try{return await channelsLoading}finally{channelsLoading=null;scheduleList()}
        }

        function updateControls(){
            input.disabled=(!ready&&!stopped)||sending||semConversa;
            input.readOnly=stopped;
            button.disabled=!ready||sending||stopped||Date.now()<cooldownUntil||!input.value.trim();
            button.textContent=sending?'Enviando…':'Enviar';
            refreshButton.disabled=starting||Boolean(loading)||sending||stopped;
            previousButton.disabled=starting||Boolean(loading)||sending||stopped;
            previousButton.hidden=!oldestCursor||stopped;
            counter.textContent=`${input.value.length} / 2000`;counter.className=input.value.length>=NEAR_LIMIT?'num is-near':'num';
        }

        // F1-R2: orientador sem projeto escolhido. Cada trabalho tem a sua conversa e quem abre é Orientandos; a página
        // não pede o canal sem projeto (o servidor recusaria com 400) e explica o caminho. Quem decide o acesso continua
        // sendo o servidor, quando a conversa for aberta.
        function semProjetoEscolhido(variosTrabalhos=false){
            semConversa=true;stopped=true;ready=false;clearTimeout(pollTimer);list.setAttribute('aria-busy','false');
            const box=variosTrabalhos?emptyState('Escolha uma conversa','Você tem mais de um trabalho com conversa. Escolha um na lista de conversas.')
                :emptyState('Escolha um orientando','Cada trabalho tem a sua conversa. Escolha um orientando na lista de conversas ou abra Orientandos.');
            if(!variosTrabalhos){const link=document.createElement('a');link.className='btn btn--sm';link.href='/teacher';link.textContent='Ir para Orientandos';box.append(link);}
            list.replaceChildren(box);lastRendered=null;
            statusBox.textContent='Nenhuma conversa aberta';convPreview.textContent='Escolha um orientando em Orientandos.';convTime.textContent='';
            if(!variosTrabalhos){const back=document.getElementById('back-link');back.href='/teacher';back.textContent='Orientandos';}
            layout?.setAttribute('data-view','lista');headTopic.textContent='';renderChannels();scheduleList();
            errorBox.textContent='';updateControls();
        }
        // 429: o servidor pede espera. O texto fica no campo, o envio volta sozinho quando o prazo acaba.
        function startCooldown(seconds){
            const wait=Math.min(Math.max(Math.ceil(Number(seconds))||30,1),300);
            cooldownUntil=Date.now()+wait*1000;clearTimeout(cooldownTimer);
            errorBox.textContent=`Muitas mensagens em pouco tempo. Aguarde ${wait} s para enviar de novo; seu texto foi mantido.`;
            const tick=()=>{
                if(stopped||Date.now()<cooldownUntil){if(!stopped)cooldownTimer=setTimeout(tick,1000);updateControls();return}
                cooldownUntil=0;errorBox.textContent='';updateControls();
            };
            cooldownTimer=setTimeout(tick,1000);
        }
        function reportError(error){
            if(error.status===429){
                statusBox.textContent='Muitas solicitações. Aguarde um instante.';
                startCooldown(error.retryAfter);updateControls();return;
            }
            if([401,403,404].includes(error.status)){
                if(error.status===401){sessionEnded=true;clearTimeout(listTimer)}
                stopped=true;ready=false;clearTimeout(pollTimer);clearTimeout(cooldownTimer);cooldownUntil=0;list.replaceChildren();lastRendered=null;recentButton.hidden=true;seenIds.clear();liveBox.textContent='';
                history.clear();pendingAcknowledgements.clear();oldestCursor=null;newestId=null;channelId=null;convPreview.textContent='Canal indisponível.';convTime.textContent='';
                statusBox.textContent=error.status===401?'Sessão encerrada. Copie o texto antes de entrar novamente.':'Canal indisponível para esta conta.';
                document.getElementById('session-link').hidden=error.status!==401;
                channelDenied=true; // recusa do canal encerra também a atualização automática; a lista segue clicável
            }else{
                statusBox.textContent='Conexão interrompida. Tente atualizar o canal.';
                if(lastRendered===null){list.replaceChildren(emptyState('Não foi possível abrir a conversa','O histórico não está disponível. Use Atualizar para tentar de novo.'))}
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
                if(!response.ok){const retryAfter=Number(response.headers?.get?.('Retry-After'));throw Object.assign(new Error(payload?.error||'Não foi possível concluir a solicitação.'),{status:response.status,code:typeof payload?.code==='string'?payload.code:undefined,retryAfter:Number.isFinite(retryAfter)&&retryAfter>0?retryAfter:undefined})}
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
            const nearBottom=lastRendered===null||stickBottom||distanceToEnd()<BOTTOM_GAP;
            const first=lastRendered===null;
            const previousScroll=list.scrollTop;
            const previousHeight=list.scrollHeight;
            lastRendered=snapshot;
            // Aviso falado só para mensagem nova da outra pessoa; o histórico inicial e as páginas anteriores entram em silêncio.
            const fresh=messages.filter(message=>!seenIds.has(message.id));
            for(const message of fresh)seenIds.add(message.id);
            const incoming=first||prepend?[]:fresh.filter(message=>message.enviado_por!==currentUserId);
            if(incoming.length){const who=incoming.at(-1).autor?.nome||'Participante';liveBox.textContent=incoming.length>1?`${incoming.length} novas mensagens de ${who}`:`Nova mensagem de ${who}`}
            list.replaceChildren();
            const now=new Date();updateConversation(messages,now);
            if(!messages.length){list.appendChild(emptyState('Nenhuma mensagem ainda','Comece a conversa: escreva abaixo e envie.'));return}
            let lastDay=null,lastSender=null,lastTime=0;
            messages.forEach(message=>{
                const when=new Date(message.criado_em),key=dayKey(when),mine=message.enviado_por===currentUserId;
                if(key!==lastDay){const separator=document.createElement('p');separator.className='msg-day';separator.textContent=dayLabel(when,now);separator.title=when.toLocaleDateString('pt-BR',{dateStyle:'full'});list.appendChild(separator);lastSender=null}
                const sequence=lastSender===message.enviado_por&&when.getTime()-lastTime<300000;
                const item=document.createElement('article');item.className=`message${mine?' mine':''}${sequence?' seq':''}`;
                const author=document.createElement('div');author.className=mine||sequence?'author sr-only':'author';author.textContent=message.autor?.nome||(mine?'Você':'Participante');
                const content=document.createElement('div');content.className='content';content.textContent=message.conteudo;
                const time=document.createElement('time');time.className='time';time.dateTime=message.criado_em;time.textContent=hourLabel(when);time.title=when.toLocaleString('pt-BR');
                item.append(author,content,time);list.appendChild(item);
                lastDay=key;lastSender=message.enviado_por;lastTime=when.getTime();
            });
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
                if(hiddenBehind())return;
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
            if(!stopped)pollTimer=setTimeout(()=>{if(document.visibilityState==='visible'&&!sending){if(hiddenBehind()){loadChannels();schedulePoll()}else{loadMessages();loadChannels()}}else schedulePoll()},20000);
        }

        async function loadMessages(older=false){
            if(stopped||switching)return;
            if(!older&&ready&&hiddenBehind())return;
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
                        render([...history.values()].sort((a,b)=>BigInt(a.ordem_canal)<BigInt(b.ordem_canal)?-1:1),{prepend:older});ready=true;renderChannels();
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
                    if(pendingAcknowledgements.size&&!hiddenBehind())statusBox.textContent='Mensagens carregadas. Não foi possível confirmar a leitura.';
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
                    role=moldura?.perfil?.funcao||null;
                    supabase=window.metis.cliente;
                    if(!supabase)throw Object.assign(new Error('Não foi possível iniciar o canal. Atualize para tentar de novo.'),{status:500});
                }
                const {data}=await supabase.auth.getSession();const session=data?.session;
                if(!session?.access_token)throw Object.assign(new Error('Entre novamente para acessar o canal.'),{status:401});
                currentUserId=session.user.id;
                if(!authWatched)supabase.auth.onAuthStateChange?.((event,next)=>{if(event==='SIGNED_OUT'||(currentUserId&&next?.user?.id&&next.user.id!==currentUserId))reportError(Object.assign(new Error('Sua sessão mudou ou expirou.'),{status:401}));});
                authWatched=true;
                // A lista de conversas carrega ao lado, sem segurar a conversa. Orientador sem projeto escolhido não pede o canal
                // (o servidor recusaria /model sem projeto): vê a lista e escolhe.
                loadChannels();
                if(requestedProject===null&&role==='professor'){semProjetoEscolhido();return}
                await openChannel();
            }catch(error){list.setAttribute('aria-busy','false');reportError(error)}
            finally{starting=false;updateControls()}
        }
        async function openChannel(){
                const modelUrl=new URL('/api/message-channel/model',API_BASE);
                if(requestedProject!==null)modelUrl.searchParams.set('project',requestedProject.toLowerCase());
                let modelPayload;
                try{modelPayload=await request(modelUrl.href)}
                catch(error){if(requestedProject===null&&['PROJECT_REQUIRED','PROJECT_SELECTION_REQUIRED'].includes(error.code)){semProjetoEscolhido(error.code==='PROJECT_SELECTION_REQUIRED');return}throw error}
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
                await ensureActiveInfo();updateHead();renderChannels();
                await loadMessages();
        }

        // Troca de conversa sem recarregar a página. O rascunho e a chave de envio ficam guardados por conversa (só na memória
        // da aba); a confirmação de leitura pendente da conversa anterior é enviada antes. Quem decide o acesso é o servidor.
        function skeleton(){
            const box=document.createElement('div');box.className='msg-esq';box.setAttribute('aria-hidden','true');
            for(let i=0;i<3;i++){const bar=document.createElement('div');bar.className='skel';box.appendChild(bar)}
            const spoken=document.createElement('p');spoken.className='sr-only';spoken.textContent='Carregando mensagens…';return [box,spoken];
        }
        function resetChannel(){
            clearTimeout(pollTimer);
            ready=false;stopped=false;semConversa=false;channelDenied=false;lastRendered=null;stickBottom=false;
            seenIds.clear();history.clear();pendingAcknowledgements.clear();oldestCursor=null;newestId=null;channelId=null;endpoint=null;readEndpoint=null;
            activeInfo=null;activeInfoFor=null;activeSummary=null;messageName=null;
            recentButton.hidden=true;liveBox.textContent='';errorBox.textContent='';document.getElementById('session-link').hidden=true;
            list.replaceChildren(...skeleton());list.setAttribute('aria-busy','true');
            statusBox.textContent='Conectando ao canal…';convPreview.textContent='Carregando mensagens…';convTime.textContent='';
            headTopic.textContent='';headName.textContent=convName.textContent=DEFAULT_NAME;
        }
        async function openConversation(id,{push=true}={}){
            if(!UUID.test(id||'')||sessionEnded||!supabase)return;
            id=id.toLowerCase();
            if(push&&window.history?.pushState)window.history.pushState({project:id},'',`${PAGE_PATH}?project=${id}`);
            const wasHidden=hiddenBehind();
            layout?.setAttribute('data-view','conversa');
            if(id===channelId&&!stopped&&!switching&&!targetProject){renderChannels();if(wasHidden)loadMessages();return}
            if(sending){statusBox.textContent='Aguarde o envio terminar para trocar de conversa.';return}
            targetProject=id;
            if(switching)return;
            switching=true;clearTimeout(pollTimer);
            try{
                if(opening)await opening;
                if(loading)await loading;
                if(pendingAcknowledgements.size&&readEndpoint&&!stopped){try{await flushAcknowledgements()}catch{/* a conversa anterior confirma de novo quando for aberta */}}
            }finally{switching=false}
            const next=targetProject;targetProject=null;
            if(sessionEnded||!next)return;
            if(next===channelId&&!stopped){renderChannels();if(ready&&!wasHidden)schedulePoll();else loadMessages();return}
            if(channelId)drafts.set(channelId,{text:input.value,pending:pendingMessage});
            resetChannel();requestedProject=next;
            const draft=drafts.get(next);drafts.delete(next);input.value=draft?.text||'';pendingMessage=draft?.pending||null;autosize();
            listSnapshot=null;renderChannels();updateControls();
            opening=(async()=>{
                starting=true;updateControls();
                try{await openChannel()}catch(error){list.setAttribute('aria-busy','false');reportError(error)}
                finally{starting=false;updateControls()}
            })();
            try{await opening}finally{opening=null}
            // Outra conversa escolhida enquanto esta abria: segue para ela.
            if(targetProject&&targetProject!==channelId)openConversation(targetProject,{push:false});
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
                pendingMessage=null;input.value='';autosize();
                stickBottom=true;
                let updated;try{updated=await loadMessages()}finally{stickBottom=false}
                if(updated){statusBox.textContent='Mensagem enviada · Canal atualizado';list.scrollTop=list.scrollHeight;recentButton.hidden=true}
                else if(!stopped)errorBox.textContent='Mensagem enviada, mas o histórico não pôde ser atualizado. Clique em Atualizar.';
            }catch(error){reportError(error)}
            finally{sending=false;updateControls();input.focus();schedulePoll()}
        });
        input.addEventListener('input',()=>{autosize();updateControls()});
        // Enter envia; Shift + Enter quebra a linha. Durante a composição de acentos (IME) o Enter pertence ao teclado.
        input.addEventListener('keydown',event=>{
            if(event.key!=='Enter'||event.isComposing||event.keyCode===229)return;
            if(event.shiftKey&&!event.ctrlKey&&!event.metaKey)return;
            event.preventDefault();if(!button.disabled)form.requestSubmit();
        });
        refreshButton.addEventListener('click',()=>{errorBox.textContent='';if(endpoint)loadMessages();else start()});
        previousButton.addEventListener('click',()=>loadMessages(true));
        moreButton?.addEventListener('click',()=>loadChannels({more:true}));
        // Celular: "Voltar" da conversa leva à lista (primeira tela). A conversa continua carregada atrás.
        // Ao ir para a lista, o selo da conversa vem do servidor (o que já foi confirmado conta como lido).
        function refreshListAfterLoad(){Promise.resolve(loading).catch(()=>{}).then(()=>loadChannels())}
        listBack?.addEventListener('click',event=>{
            event.preventDefault();
            if(window.history?.pushState)window.history.pushState({},'',PAGE_PATH);
            layout?.setAttribute('data-view','lista');renderChannels();if(channelId)focusItem(channelId);refreshListAfterLoad();
        });
        window.addEventListener('popstate',()=>{
            const project=new URLSearchParams(window.location.search).get('project');
            if(project&&UUID.test(project))openConversation(project,{push:false});else{layout?.setAttribute('data-view','lista');renderChannels();refreshListAfterLoad()}
        });
        recentButton.addEventListener('click',()=>{list.scrollTop=list.scrollHeight;recentButton.hidden=true;list.focus()});
        list.addEventListener('scroll',()=>{if(distanceToEnd()<BOTTOM_GAP)recentButton.hidden=true});
        document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&endpoint&&!stopped&&!sending&&!hiddenBehind())loadMessages()});
        window.addEventListener('online',()=>{if(endpoint&&!stopped&&!sending&&!hiddenBehind())loadMessages()});
        // Rascunho da conversa aberta (campo) e das demais conversas ainda na memória da aba.
        const hasDraft=()=>Boolean(input.value.trim())||[...drafts].some(([id,draft])=>id!==channelId&&String(draft?.text||'').trim());
        window.addEventListener('beforeunload',event=>{if(hasDraft()){event.preventDefault();event.returnValue=''}});
        window.addEventListener('pagehide',()=>clearTimeout(pollTimer));
        window.addEventListener('pageshow',event=>{if(event.persisted&&endpoint&&!stopped&&!sending&&!hiddenBehind())loadMessages()});
        opening=start().finally(()=>{opening=null});
