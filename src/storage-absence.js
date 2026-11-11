'use strict';

// Ausência confirmada de um objeto no Storage privado.
// O SDK (@supabase/storage-js 2.112.3) devolve `{ data: false, error: StorageApiError }` em exists()
// para objeto ausente (HEAD 400/404); `{ data: true, error: null }` quando existe. Qualquer outro
// status (401/403/5xx), erro sem status inequívoco ou `data` diferente de false é dúvida (fail-closed).
function storageErrorStatus(error) {
    if (!error || typeof error !== 'object') return undefined;
    // StorageApiError expõe `status`; StorageUnknownError carrega o status em originalError.status.
    if (Number.isInteger(error.status)) return error.status;
    if (error.originalError && Number.isInteger(error.originalError.status)) return error.originalError.status;
    return undefined;
}

function storageAbsenceConfirmed(checked) {
    if (!checked || typeof checked !== 'object' || checked.data !== false) return false;
    if (checked.error === null) return true;
    if (checked.error === undefined) return false;
    const status = storageErrorStatus(checked.error);
    return status === 400 || status === 404;
}

module.exports = { storageAbsenceConfirmed, storageErrorStatus };
