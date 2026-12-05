#!/data/data/com.termux/files/usr/bin/bash
# Arranca el servidor de Hábitos & Entreno dentro del propio teléfono (Termux).
cd "$(dirname "$0")" || exit 1

# Evita que Android duerma el proceso.
command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock

echo "Servidor en http://127.0.0.1:3001  (deja Termux abierto)"
exec node server.js
