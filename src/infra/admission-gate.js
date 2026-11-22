'use strict';

// F1-Q: porta de entrada em fila (FIFO) para uma operação que espera trava no banco.
// No máximo `concurrency` operações rodam ao mesmo tempo (cada uma segura uma conexão do pool); as demais esperam
// aqui, em memória, na ordem de chegada, até `maxWaitMs`. Fila cheia (`maxWaiting`) ou espera estourada: a operação
// NÃO é executada e `run` rejeita com `busy` (nada chegou ao banco). Não repete nada sozinha.
function createAdmissionGate({ concurrency, maxWaiting, maxWaitMs, setTimer = setTimeout, clearTimer = clearTimeout }) {
    for (const [name, value, min, max] of [['concurrency', concurrency, 1, 100], ['maxWaiting', maxWaiting, 0, 10000], ['maxWaitMs', maxWaitMs, 1, 60000]]) {
        if (!Number.isInteger(value) || value < min || value > max) throw new TypeError(`Parâmetro ${name} inválido.`);
    }
    let active = 0;
    const waiting = [];

    function busy(reason) {
        return Object.assign(new Error('Fila de entrada ocupada.'), { admissionBusy: true, reason });
    }
    function next() {
        while (active < concurrency && waiting.length) {
            const entry = waiting.shift();
            clearTimer(entry.timer);
            active += 1;
            entry.resolve();
        }
    }
    function acquire() {
        if (active < concurrency && waiting.length === 0) { active += 1; return Promise.resolve(); }
        if (waiting.length >= maxWaiting) return Promise.reject(busy('full'));
        return new Promise((resolve, reject) => {
            const entry = { resolve, timer: null };
            entry.timer = setTimer(() => {
                const index = waiting.indexOf(entry);
                if (index >= 0) { waiting.splice(index, 1); reject(busy('timeout')); }
            }, maxWaitMs);
            entry.timer?.unref?.();
            waiting.push(entry);
        });
    }
    async function run(operation) {
        await acquire();
        try { return await operation(); }
        finally { active -= 1; next(); }
    }
    return Object.freeze({ run, stats: () => ({ active, waiting: waiting.length }) });
}

module.exports = { createAdmissionGate };
