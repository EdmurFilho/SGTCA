'use strict';
// F4-B: diferença entre o texto de duas versões, calculada no navegador (o servidor só entrega os dois textos).
// Duas etapas: (1) parágrafos inteiros (linhas) com Myers; (2) palavras dentro de cada trecho alterado. Espaços não
// contam como mudança. Tudo tem limite: acima dele a comparação cai para parágrafos inteiros ou avisa que há
// diferenças demais, sem travar a página. Serve ao navegador (window.MetisVersionDiff) e aos testes (module.exports).
(function (root) {
    const LIMITS = Object.freeze({
        maxChars: 400000,      // por versão (o teto do banco)
        maxLines: 20000,       // parágrafos por versão
        maxLineEdits: 3000,    // parágrafos alterados (etapa 1)
        maxWordTokens: 6000,   // palavras por lado num trecho alterado (etapa 2)
        maxWordEdits: 2500,    // palavras alteradas num trecho (etapa 2)
        // F4-R2 (I-2): total de mudanças que a página desenha. Acima disso a comparação para e avisa (uma revisão
        // muito pesada chegava a 11 mil mudanças e 22 mil marcas, com segundos de trava no navegador).
        maxChanges: 2000,
    });
    const WORD = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]/gu;
    // Só palavras e números contam na soma do que entrou e saiu (pontuação muda junto, mas não conta).
    const counts = key => /[\p{L}\p{N}]/u.test(key) ? 1 : 0;

    // Myers O(ND) com teto de edições. Devolve [['eq'|'del'|'ins', i, j]...] ou null quando passa do teto.
    function myers(a, b, maxEdits) {
        const n = a.length, m = b.length, max = n + m, offset = max + 1;
        const v = new Int32Array(2 * max + 3);
        const trace = [];
        let found = -1;
        for (let d = 0; d <= Math.min(max, maxEdits); d++) {
            trace.push(v.slice(offset - d - 1, offset + d + 2));
            for (let k = -d; k <= d; k += 2) {
                let x = (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) ? v[offset + k + 1] : v[offset + k - 1] + 1;
                let y = x - k;
                while (x < n && y < m && a[x] === b[y]) { x++; y++; }
                v[offset + k] = x;
                if (x >= n && y >= m) { found = d; break; }
            }
            if (found >= 0) break;
        }
        if (found < 0) return null;
        const ops = [];
        let x = n, y = m;
        for (let d = found; d > 0; d--) {
            const saved = trace[d], base = d + 1; // saved[k + base] = V[k] antes do passo d
            const k = x - y;
            const prevK = (k === -d || (k !== d && saved[k - 1 + base] < saved[k + 1 + base])) ? k + 1 : k - 1;
            const prevX = saved[prevK + base], prevY = prevX - prevK;
            while (x > prevX && y > prevY) { ops.push(['eq', x - 1, y - 1]); x--; y--; }
            if (x === prevX) ops.push(['ins', -1, y - 1]); else ops.push(['del', x - 1, -1]);
            x = prevX; y = prevY;
        }
        while (x > 0 && y > 0) { ops.push(['eq', x - 1, y - 1]); x--; y--; }
        return ops.reverse();
    }

    function tokens(text) {
        const out = [];
        let match, last = 0;
        WORD.lastIndex = 0;
        while ((match = WORD.exec(text))) {
            if (out.length) out[out.length - 1].text += text.slice(last, match.index);
            else if (match.index > 0) out.push({ key: '', text: text.slice(0, match.index) });
            out.push({ key: match[0], text: match[0] });
            last = match.index + match[0].length;
        }
        if (out.length) out[out.length - 1].text += text.slice(last); else if (text) out.push({ key: '', text });
        return out;
    }

    const lineKey = line => line.replace(/\s+/g, ' ').trim();
    function paragraphs(text) { return String(text || '').split('\n').map(line => line.replace(/\s+$/, '')).filter(line => line.trim()); }

    // Junta pedaços vizinhos do mesmo tipo e da mesma mudança.
    function push(list, type, text, change) {
        if (!text) return;
        const prev = list[list.length - 1];
        if (prev && prev.type === type && prev.change === change) prev.text += text;
        else list.push(type === 'eq' ? { type, text } : { type, text, change });
    }

    function compare(before, after, limits = LIMITS) {
        const a = String(before || ''), b = String(after || '');
        if (a.length > limits.maxChars || b.length > limits.maxChars) return { status: 'grande_demais' };
        const pa = paragraphs(a), pb = paragraphs(b);
        if (pa.length > limits.maxLines || pb.length > limits.maxLines) return { status: 'grande_demais' };
        // Etapa 1: parágrafos iguais nas pontas saem antes (o caso comum: poucas mudanças no meio).
        const ka = pa.map(lineKey), kb = pb.map(lineKey);
        let start = 0;
        while (start < ka.length && start < kb.length && ka[start] === kb[start]) start++;
        let endA = ka.length, endB = kb.length;
        while (endA > start && endB > start && ka[endA - 1] === kb[endB - 1]) { endA--; endB--; }
        const middle = myers(ka.slice(start, endA), kb.slice(start, endB), limits.maxLineEdits);
        if (!middle) return { status: 'diferencas_demais' };
        const ops = [];
        for (let i = 0; i < start; i++) ops.push(['eq', i, i]);
        for (const [type, i, j] of middle) ops.push([type, i < 0 ? -1 : i + start, j < 0 ? -1 : j + start]);
        for (let i = endA, j = endB; i < ka.length; i++, j++) ops.push(['eq', i, j]);

        const left = [], right = [], changes = [];
        let added = 0, removed = 0;
        const newChange = () => { changes.push({ id: changes.length + 1, removed: '', added: '' }); return changes.length; };
        let k = 0;
        while (k < ops.length) {
            if (ops[k][0] === 'eq') {
                left.push([{ type: 'eq', text: pa[ops[k][1]] }]); right.push([{ type: 'eq', text: pb[ops[k][2]] }]);
                k++; continue;
            }
            const gone = [], come = [];
            while (k < ops.length && ops[k][0] !== 'eq') { if (ops[k][0] === 'del') gone.push(pa[ops[k][1]]); else come.push(pb[ops[k][2]]); k++; }
            // Etapa 2: palavras dentro do trecho (parágrafo a parágrafo quando os dois lados têm o mesmo número).
            const pairs = gone.length === come.length ? gone.map((g, i) => [[g], [come[i]]]) : [[gone, come]];
            for (const [g, c] of pairs) {
                const outL = [], outR = [];
                const ta = tokens(g.join('\n')), tb = tokens(c.join('\n'));
                const raw = g.length && c.length && ta.length <= limits.maxWordTokens && tb.length <= limits.maxWordTokens
                    ? myers(ta.map(t => t.key), tb.map(t => t.key), limits.maxWordEdits) : null;
                const word = raw && absorbShortEqual(raw, ta, tb);
                if (word) {
                    let current = 0;
                    for (const [type, i, j] of word) {
                        if (type === 'eq') { current = 0; push(outL, 'eq', ta[i].text); push(outR, 'eq', tb[j].text); continue; }
                        if (!current) current = newChange();
                        if (type === 'del') { push(outL, 'del', ta[i].text, current); changes[current - 1].removed += ta[i].text; removed += counts(ta[i].key); }
                        else { push(outR, 'ins', tb[j].text, current); changes[current - 1].added += tb[j].text; added += counts(tb[j].key); }
                    }
                } else {
                    const id = newChange();
                    for (const t of ta) { push(outL, 'del', t.text, id); removed += counts(t.key); }
                    for (const t of tb) { push(outR, 'ins', t.text, id); added += counts(t.key); }
                    changes[id - 1].removed = ta.map(t => t.text).join(''); changes[id - 1].added = tb.map(t => t.text).join('');
                }
                // Um parágrafo por linha de saída: as quebras dentro do trecho viram parágrafos de novo.
                splitLines(outL).forEach(p => left.push(p)); splitLines(outR).forEach(p => right.push(p));
                // Passou do total de mudanças que dá para mostrar: para aqui, sem montar o resto.
                if (changes.length > limits.maxChanges) return { status: 'mudancas_demais', limite: limits.maxChanges };
            }
        }
        for (const change of changes) { change.removed = change.removed.trim(); change.added = change.added.trim(); }
        return { status: 'ok', left, right, changes, added, removed };
    }

    // Leitura: um pedaço igual curto (até 2 palavras) espremido entre duas mudanças vira parte da mudança.
    // "pretende mostrar a importância" -> "investiga como a memória" fica uma troca só, e não três.
    function absorbShortEqual(ops, ta, tb) {
        const out = ops.slice();
        let k = 0;
        while (k < out.length) {
            if (out[k][0] !== 'eq') { k++; continue; }
            let end = k;
            while (end < out.length && out[end][0] === 'eq') end++;
            const words = out.slice(k, end).reduce((n, op) => n + counts(ta[op[1]].key), 0);
            if (k > 0 && end < out.length && words <= 2 && !out.slice(k, end).some(op => /\n/.test(ta[op[1]].text + tb[op[2]].text))) {
                const swapped = out.slice(k, end).flatMap(([, i, j]) => [['del', i, -1], ['ins', -1, j]]);
                out.splice(k, end - k, ...swapped);
                k += swapped.length;
            } else k = end;
        }
        return out;
    }

    function splitLines(segments) {
        const lines = [[]];
        for (const seg of segments) {
            const parts = seg.text.split('\n');
            parts.forEach((part, index) => {
                if (index > 0) lines.push([]);
                if (part) lines[lines.length - 1].push({ ...seg, text: part });
            });
        }
        return lines.filter(line => line.length);
    }

    const api = { compare, myers, tokens, LIMITS };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MetisVersionDiff = api;
})(typeof window !== 'undefined' ? window : globalThis);
