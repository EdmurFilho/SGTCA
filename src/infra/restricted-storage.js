'use strict';

// P6: a API só precisa de download e upload no bucket documental. O cliente administrativo do Supabase expõe
// storage inteiro (outros buckets, listagem, remoção, URLs assinadas, createBucket...). Este invólucro entrega aos serviços
// apenas `.from(documentBucket)` com os métodos explicitamente permitidos; qualquer outra coisa falha fechada.
const DEFAULT_METHODS = Object.freeze(['download', 'upload']);

function forbidden(what) {
    return Object.assign(new Error(`STORAGE_ACCESS_FORBIDDEN: ${what}`), { code: 'STORAGE_ACCESS_FORBIDDEN' });
}

function guard(target, allowed, label) {
    return new Proxy(target, {
        get(_object, key) {
            // Símbolos e 'then' não são acessos de dados (inspeção, await, util.inspect).
            if (typeof key === 'symbol' || key === 'then') return undefined;
            if (!Object.hasOwn(allowed, key)) throw forbidden(`${label}.${String(key)}`);
            return allowed[key];
        },
        set() { throw forbidden(`${label} é somente leitura`); },
        defineProperty() { throw forbidden(`${label} é somente leitura`); },
        deleteProperty() { throw forbidden(`${label} é somente leitura`); },
        has(_object, key) { return Object.hasOwn(allowed, key); },
    });
}

function createRestrictedStorage({ storage, documentBucket, methods = DEFAULT_METHODS }) {
    if (!storage || typeof storage.from !== 'function') throw new TypeError('storage é obrigatório.');
    if (typeof documentBucket !== 'string' || !/^[\w][\w.-]{0,99}$/.test(documentBucket)) {
        throw new TypeError('documentBucket inválido.');
    }
    if (!Array.isArray(methods) || methods.some(name => !['download', 'upload', 'remove'].includes(name))) {
        throw new TypeError('Métodos de Storage permitidos inválidos.');
    }
    const bucketMethods = Object.freeze([...new Set(methods)]);
    return guard({}, Object.freeze({
        from(bucketName) {
            if (bucketName !== documentBucket) throw forbidden('bucket não permitido');
            const bucket = storage.from(documentBucket);
            const allowed = {};
            for (const name of bucketMethods) {
                if (typeof bucket?.[name] !== 'function') throw forbidden(`método ${name} indisponível`);
                allowed[name] = (...args) => bucket[name](...args);
            }
            return guard({}, Object.freeze(allowed), 'bucket');
        },
    }), 'storage');
}

module.exports = { createRestrictedStorage, DEFAULT_METHODS };
