    // Proteção síncrona: impede o envio HTML tradicional mesmo se a lógica de
    // autenticação não conseguir inicializar por falha de rede ou de script.
    (() => {
        const form = document.getElementById('login-form');
        form.addEventListener('submit', (evento) => {
            evento.preventDefault();
            if (window.sgtcaLoginReady) return;

            const alerta = document.getElementById('alert-box');
            document.getElementById('alert-message').textContent =
                'Não foi possível inicializar o login. Atualize a página e tente novamente.';
            alerta.className = 'field__error';
            alerta.hidden = false;
        });
    })();

