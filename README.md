# Alfred

Assistant local et hybride propulsé par un serveur Node.js léger (`server.js`), un moteur cognitif (`cognition.js`) et des cycles d'exploration en veille (`curiosity.js`), conçu pour tourner sur un appareil local léger (comme un smartphone sous Termux) tout en déportant les charges LLM/GPU lourdes vers un nœud distant (ex. Ollama / GPU dédié).

---

## Fonctionnalités clés

* **Interface web & API réactives :** le serveur HTTP reste disponible même lorsque les traitements d'IA intensifs sont mis en pause.
* **Conscience active & curiosité (`cognition.js`, `curiosity.js`) :** gestion de fils de réflexion, spéculation et cycles d'inactivité contrôlés.
* **Cache & résilience :** mise en cache mémoire (ex. `/api/news`) et chargement sécurisé des états persistants.
* **Contrôle thermique en une commande :** bascule rapide (`stop-alfred` / `start-alfred` / `alfred-status`) pour limiter la chauffe matérielle quand la pièce monte en température.

---

## Architecture

| Composant | Rôle principal | Emplacement typique |
| :--- | :--- | :--- |
| **`server.js`** | Serveur web, routes API (`/api/query`, `/api/news`, `/api/cognition/...`, `/api/curiosity/...`), cache et garde de pause IA. | `~/blog/server.js` |
| **`cognition.js`** | Moteur de threads cognitifs, file d'attente GPU et exécution cadencée (`tick()`). | `~/blog/cognition.js` |
| **`curiosity.js`** | Cycles d'inactivité (`runIdleCycle`) et analyse des lacunes contextuelles. | `~/blog/curiosity.js` |
| **Nœud LLM / GPU distant** | Exécution des modèles lourds (ex. via tunnel Ollama) déportée hors de l'appareil léger. | Distant (`OLLAMA_URL` / tunnel) |
| **Commandes CLI** | Pilotage rapide de la pause IA et de l'état du service. | `~/bin/stop-alfred`, `~/bin/start-alfred`, `~/bin/alfred-status` |

---

## Contrôle thermique (`stop-alfred` / `start-alfred`)

Lorsque la charge de calcul fait grimper la température de la pièce, Alfred peut couper l'activité IA sans arrêter l'interface web :

* **`stop-alfred`** : active le drapeau de pause (`data/ai_paused.flag`), arrête les threads cognitifs actifs, vide la file GPU, bloque les cycles de curiosité et empêche les nouvelles requêtes de génération IA (sans rejouer automatiquement les requêtes interrompues à la reprise).
* **`start-alfred`** : retire le drapeau de pause et réactive les moteurs cognitifs.
* **`alfred-status`** : affiche l'état du serveur web (PID et réponse HTTP locale) ainsi que l'état de l'IA (`ACTIVE` ou `EN PAUSE`).

```bash
alfred-status
stop-alfred
alfred-status
start-alfred
