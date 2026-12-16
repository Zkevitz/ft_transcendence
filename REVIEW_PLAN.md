# Revue complète de ft_transcendence : plan de reprise

Revue faite par lecture du code (backend, frontend, infra). Rien n'a été exécuté : pas de `node_modules`, donc ni build ni tests. Les problèmes sont classés par priorité. Chaque entrée donne le fichier, le problème et la correction proposée.

- **P0** : faille de sécurité exploitable. À corriger en premier, un correcteur de 42 la trouvera.
- **P1** : bug fonctionnel ou crash.
- **P2** : architecture et qualité du code.
- **P3** : infra, configuration et confort de développement.

---

## P0 : sécurité critique

### 0.1 Prise de contrôle de compte sans mot de passe via `/CliToken`
[userRoutes.ts:295](src/backend/src/Routes/userRoutes.ts#L295)
- La route n'est pas authentifiée. Elle prend un `username` et, si `users.twofa` est rempli, renvoie un JWT pour cet utilisateur.
- La colonne `twofa` sert aussi à stocker le **code 2FA**, par exemple `123456`. `jwt.verify(123456)` lève une exception, et le bloc `catch` **signe un nouveau token pour la victime** puis le renvoie.
- Conséquence : on connaît le pseudo d'un utilisateur qui a déjà utilisé la 2FA, on obtient un accès complet à son compte.
- Autre bug : la route fait un double `reply.send` (201 puis 409 à la ligne 314).
- **Correction** : ne jamais émettre de token à partir d'un simple pseudo. Les comptes CLI doivent s'authentifier, par mot de passe ou par un token fourni une seule fois à la création. Il faut aussi une colonne dédiée `cli_token` (ou mieux, aucun stockage) séparée du code 2FA.

### 0.2 IDOR généralisé : l'ID vient de l'URL, pas du JWT
✅ *Corrigé : hook global dans `src/backend/src/auth.ts` et `currentUserId(request)` sur les routes « moi ». Reste à faire : un DTO public pour `GET /users/:id` (voir 0.3).*

Toutes les routes `/:id` de [userRoutes.ts](src/backend/src/Routes/userRoutes.ts) : `updateUser`, `updatePassword`, `changeTwoFaOption`, `AddFriend`, `acceptFriendRequest`, `blockUser`, `UploadProfilAvatar`, `getBlockedUsers`, etc.
- `authenticateToken` vérifie qu'un token est valide, mais les routes utilisent ensuite `request.params.id`. N'importe quel utilisateur connecté peut donc modifier l'email ou le pseudo d'un autre, désactiver sa 2FA, changer son avatar, accepter des demandes d'ami à sa place, etc.
- **Correction** : utiliser `request.user.id` partout et supprimer `:id` des routes qui agissent « en tant que moi ».

### 0.3 Fuite du code 2FA et du token CLI via `GET /users/:id`
[userService.ts:241](src/backend/src/services/userService.ts#L241) et [userService.ts:221](src/backend/src/services/userService.ts#L221)
- `getUserById` et `getUserByUsername` font un `SELECT *` et ne retirent que `password_hash`. La colonne `twofa`, qui contient le code 2FA en cours ou le JWT CLI, est donc renvoyée à n'importe quel utilisateur connecté.
- **Correction** : lister explicitement les colonnes publiques. Prévoir un DTO « profil public » distinct du « profil privé ».

### 0.4 Routes de chat sans aucune authentification
✅ *Corrigé : le WebSocket est authentifié par `?token=`, l'expéditeur est pris dans le token, et l'appartenance à la conversation est vérifiée avant lecture ou suppression.*

[MessagingRoutes.ts](src/backend/src/Routes/MessagingRoutes.ts)
- WebSocket `/ws/chat?userId=X` : on se connecte en tant que n'importe qui. L'expéditeur est en plus lu dans `data.userId` du message, ce qui permet d'**envoyer des messages au nom d'un autre**.
- `GET /getMessageFromConv/:id` permet de lire n'importe quelle conversation.
- `POST /deleteConversation/:id` permet de supprimer n'importe quelle conversation.
- `getConvAndMsg`, `createConversation`, `isUserConnected` et `checkIfConversationExists` n'ont pas d'`onRequest` non plus.
- **Correction** : authentifier le WebSocket, avec un token dans la query ou un cookie vérifié au handshake. Prendre l'expéditeur dans le token, et vérifier que l'utilisateur appartient bien à la conversation avant toute lecture ou suppression.

### 0.5 Routes Pong et CLI sans authentification, état de jeu fourni par le client
🟡 *En partie corrigé : toutes les routes exigent maintenant un token. L'état de jeu reste toutefois fourni par le client, et n'importe quel utilisateur connecté peut toujours envoyer des touches pour n'importe quel match.*

[pongRoutes.ts](src/backend/src/Routes/pongRoutes.ts)
- `/ws/game`, `/ws/pong/start|reset|keydown|keyup` et `/cli/pong/*` sont ouvertes à tous.
- Avec `keydown`, on peut déplacer la raquette de n'importe quel joueur de n'importe quel match, en passant un `player_id` arbitraire.
- `init_player_gamestate` crée l'état de jeu à partir des données envoyées par le client : joueurs, `isAI`, `tournament_id`.
- **Correction** : authentifier les routes et construire l'état de jeu côté serveur à partir de la table `matches`. N'accepter les touches que du joueur authentifié, et uniquement pour sa propre raquette.

### 0.6 Les résultats de match et de tournoi sont décidés par le client
[userRoutes.ts:778](src/backend/src/Routes/userRoutes.ts#L778) (`addResult`), `addWinner`, `updatePlayerStats`, `updateStatus`, `addMatch` et `addPlayer`. Logique côté client : [renderGamePage.ts:133](src/frontend/src/pages/renderGamePage.ts#L133).
- Le client envoie lui-même le score et le gagnant. `updatePlayerStats` peut être appelé en boucle pour gonfler les statistiques.
- **Correction** : à la fin de la partie, `pongGameLoop` écrit lui-même le résultat en base. Supprimer les routes d'écriture de résultats exposées au client, ou les réserver au serveur.

### 0.7 Comptes ChatBot et IA connectables avec un mot de passe connu
[server.ts:111](src/backend/server.ts#L111) et [userRoutes.ts:1067](src/backend/src/Routes/userRoutes.ts#L1067)
- `ChatBot` a pour mot de passe `ChatBot`, et les comptes `aiNNN` ont `ai`. Les deux sont hachés avec bcrypt, donc `/usernameLogin` les accepte.
- `/create-user-ai` n'est pas authentifiée : n'importe qui peut créer des utilisateurs en masse.
- **Correction** : marquer ces comptes avec un hash invalide (par exemple `!`) et un `auth_provider` dédié refusé au login. Authentifier `/create-user-ai`, ou mieux, ne créer qu'un seul compte IA.

### 0.8 XSS stockées
- Le contenu des messages de chat est inséré avec `innerHTML` dans [renderChatBox.ts:375](src/frontend/src/pages/renderChatBox.ts#L375) et [renderChatBox.ts:505](src/frontend/src/pages/renderChatBox.ts#L505). L'échappement est fait **par le client émetteur** avant l'envoi, donc un message envoyé directement sur le WebSocket passe tel quel.
- Les pseudos et `avatar_url` sont insérés sans échappement dans [renderFriendList.ts:185](src/frontend/src/pages/renderFriendList.ts#L185), [renderTournamentPage.ts:87](src/frontend/src/pages/renderTournamentPage.ts#L87), [renderTournamentRound.ts:82](src/frontend/src/pages/renderTournamentRound.ts#L82) et [renderChatBox.ts:190](src/frontend/src/pages/renderChatBox.ts#L190). Ces valeurs peuvent venir de Google, de la CLI ou d'un appel direct à `updateUser`.
- L'upload d'avatar accepte n'importe quel type de fichier ([userRoutes.ts:939](src/backend/src/Routes/userRoutes.ts#L939)). Un `.svg` ou `.html` contenant du JS est ensuite servi depuis l'origine de l'API.
- **Correction** : échapper **à l'affichage** et non à la saisie. Utiliser `textContent` ou `escapeHtml` systématiquement. Valider `avatar_url` côté serveur (`https://` uniquement ou upload interne). Pour les uploads : liste blanche de types MIME (png, jpeg, webp), vérification des magic bytes, nom de fichier généré par le serveur et limite de taille.

### 0.9 2FA faible
[EmailService.ts](src/backend/src/services/EmailService.ts) et [userRoutes.ts:235](src/backend/src/Routes/userRoutes.ts#L235)
- Le code est généré avec `Math.random()` et chaque chiffre va de 1 à 9 (jamais 0).
- Aucune expiration, alors que l'email annonce « valide 10 min ». Le code n'est pas effacé après usage.
- `/final-log` n'a aucune limite de tentatives (brute-force possible) et prend le `userID` dans le body.
- **Correction** : utiliser `crypto.randomInt`. Stocker `twofa_code_hash` et `twofa_expires_at`, compter les tentatives, effacer le code après succès. Lier le challenge à un token temporaire émis par `/login` au lieu d'un `userID` passé en clair.

### 0.10 Autres points de sécurité
- `POST /logout/:id` n'est pas authentifiée : n'importe qui peut déconnecter n'importe qui et diffuser l'événement ([userRoutes.ts:348](src/backend/src/Routes/userRoutes.ts#L348)).
- Secret JWT par défaut `'secretPhrase'` ([server.ts:62](src/backend/server.ts#L62)). Le serveur doit refuser de démarrer si `JWTS` est absent.
- Les cookies sont en `secure: false` alors que tout passe en HTTPS. `maxAge: 2592000000` est exprimé en **secondes** par `@fastify/cookie`, ce qui donne environ 82 ans au lieu de 30 jours.
- Le refresh token n'a ni rotation ni révocation. Après un logout, l'ancien cookie reste valable 30 jours.
- Les mots de passe des comptes Google et CLI sont stockés **en clair** dans `password_hash` ([userService.ts:123](src/backend/src/services/userService.ts#L123)).
- Google OAuth rattache automatiquement un compte local qui a le même email : décision à documenter et à assumer.
- Les erreurs internes sont renvoyées au client (`${err}`, `{error: err}`) un peu partout.
- Aucune validation d'entrée : pas de schémas JSON Fastify, `parseInt` peut donner `NaN`, pas de contrainte sur la longueur ou les caractères du pseudo, ni sur le format de l'email, ni sur la robustesse du mot de passe.
- Aucun rate limiting (`@fastify/rate-limit`) sur `/login`, `/register`, `/final-log` et `/CliToken`.

---

## P1 : bugs fonctionnels et crashs

### Crashs du serveur (exception levée dans un callback sqlite3)
- `getMatchScores` lit `row.player1_score` sans vérifier `row` ([TournamentService.ts:382](src/backend/src/services/TournamentService.ts#L382)). Un `POST /cli/pong/status` sans authentification avec un `match_id` inexistant **fait planter le processus**.
- `updatePassword` : quand l'utilisateur n'existe pas, `resolve(null)` est appelé sans `return`, puis `row.password_hash` provoque un crash ([userService.ts:377](src/backend/src/services/userService.ts#L377)).
- Plus généralement, il manque un `return` après `reject(err)` dans beaucoup de services, le code continue après le rejet. Ajouter aussi `process.on('uncaughtException')` pour journaliser l'erreur, mais corriger la cause réelle.

### Réponses envoyées deux fois (`Reply already sent`)
- `/CliToken` aux lignes 306/311 puis 314.
- `/tournament/isactive` ([userRoutes.ts:686](src/backend/src/Routes/userRoutes.ts#L686)) : la branche 403 n'a pas de `return`.
- `/tournament/deactivate` ([userRoutes.ts:703](src/backend/src/Routes/userRoutes.ts#L703)).
- `/updateUser` ([userRoutes.ts:426](src/backend/src/Routes/userRoutes.ts#L426)) : la branche 501 n'a pas de `return`.

### Statut en ligne incohérent
- `updateUserOnlineStatus` **inverse** le statut au lieu de le fixer ([userService.ts:470](src/backend/src/services/userService.ts#L470)). Elle est appelée à la fermeture du WebSocket ([MessagingRoutes.ts:121](src/backend/src/Routes/MessagingRoutes.ts#L121)). Scénario : logout (statut passé à offline), puis fermeture du socket, et l'utilisateur **repasse online**.
- La map `clients` ne garde qu'un socket par utilisateur. Avec 2 onglets, fermer l'un supprime aussi l'autre de la map.
- **Correction** : `setOnline(id, bool)` explicite, compteur de connexions par utilisateur, et statut offline uniquement quand ce compteur tombe à 0.

### Pong
- Faute de frappe `"http//"` (sans `:`) en dev dans [renderGamePage.ts:113](src/frontend/src/pages/renderGamePage.ts#L113) : le reset en fin de partie échoue toujours en dev.
- `keysHeldMap` est indexée tantôt par une `string`, tantôt par un `number`. Dans [pongRoutes.ts:178](src/backend/src/Routes/pongRoutes.ts#L178) et [pongRoutes.ts:184](src/backend/src/Routes/pongRoutes.ts#L184), on fait `get(matchId.toString())` mais `set(matchId, …)`. Si le client envoie un nombre, les touches sont stockées sous une autre clé et ignorées.
- Collision avec les murs : la position n'est pas recalée et le rayon de la balle n'est pas pris en compte ([pongGameLoop.ts:134](src/backend/src/Routes/pongGameLoop.ts#L134)). La balle peut rester « collée » au mur et rebondir en boucle.
- L'IA lit l'état complet à 60 Hz et déplace directement la raquette. **Le sujet du module IA impose une vision rafraîchie une fois par seconde et une simulation des touches clavier** : en l'état, le module serait refusé en évaluation. Sa prédiction ignore aussi les rebonds et divise par `vx`.
- `/ws/pong/start` bascule pause/lecture sans vérifier qui fait la demande.
- La boucle à 60 FPS diffuse l'état même quand la partie est `stopped`.
- Le message `GOOD GAME X — YOU WON!` s'affiche pour tout le monde, y compris quand l'IA gagne ([renderGamePage.ts:104](src/frontend/src/pages/renderGamePage.ts#L104)).
- Le CLI Pong n'est pas un vrai Pong : on augmente le score en tapant `score <nom>` ([cliPong.js](src/frontend/cliPong.js)). Si le module « Server-side Pong + API/CLI » est revendiqué, le CLI doit vraiment jouer contre le serveur ou contre des joueurs web.

### Tournois
- `deleteTournamentPlayer` filtre sur une colonne `alias` qui n'existe pas : la route échoue toujours ([TournamentService.ts:246](src/backend/src/services/TournamentService.ts#L246)).
- `isTournamentLaunched` est une `Map` globale en mémoire, sans authentification : un seul tournoi peut exister pour tout le serveur, et n'importe qui peut le désactiver.
- Toute l'orchestration du bracket est faite par le client. Elle doit passer côté serveur, comme indiqué en 0.6.
- `getOrCreateCurrentTournament` a une condition de course : deux requêtes simultanées créent deux tournois.
- `updatePlayerStatsAfterTournament` compte aussi les matchs non joués dans `games_played`.
- Dans `getMatchHistory`, la catégorie `PRACTICE` n'est jamais atteinte, puisque `matches.tournament_id` est `NOT NULL`.
- Le joueur IA / ChatBot est supposé avoir l'**id 1** ([pongRoutes.ts:279](src/backend/src/Routes/pongRoutes.ts#L279), [renderGamePage.ts:492](src/frontend/src/pages/renderGamePage.ts#L492), [MessagingRoutes.ts:55](src/backend/src/Routes/MessagingRoutes.ts#L55)). Récupérer son id réel au démarrage au lieu de le coder en dur.

### Authentification côté frontend
- `api.ts` **importe des modules du backend** (`FriendShipService`, `userService`) à la ligne 1 et à la ligne 4 de [api.ts](src/frontend/src/API/api.ts). Cela tire `sqlite3` et `bcrypt` dans le bundle Vite et peut casser le build.
- `/tournament/invite` est appelée par le frontend mais n'existe pas dans le backend.
- `isExpired()` renvoie l'inverse de ce que son nom indique ([auth.ts](src/frontend/src/API/auth.ts)).
- `refreshToken()` appelle `getUserId()`, qui rappelle `refreshToken()` : risque de récursion, et `alert()` est utilisé pour notifier l'utilisateur.
- `fetchApi` appelle `isValid()`, qui peut déclencher un refresh, puis rappelle `refreshToken()` : plusieurs refresh pour une seule requête.
- `change2FaOption` stocke `isActivated ? 0 : 1` ([userService.ts:432](src/backend/src/services/userService.ts#L432)). La sémantique est inversée et prête à confusion. Renommer en `setTwoFa(enabled)`.
- Les routes protégées ne sont pas gardées par le routeur : chaque page le fait (ou non) de son côté.

### HTTP et HTTPS en dev
- Le backend tourne **toujours** en HTTPS, mais en dev plusieurs URL utilisent `http://` : `API_URL`, les URL du WebSocket, `callbackUri` OAuth, les URL d'avatars et les redirections Google ([userRoutes.ts:996](src/backend/src/Routes/userRoutes.ts#L996), [server.ts:91](src/backend/server.ts#L91)). De son côté, Vite sert en HTTP sans configuration HTTPS, alors que le README annonce `https://localhost:3001`.
- **Correction** : HTTPS partout (ajouter un `vite.config.ts` avec `server.https`) et une seule variable `PUBLIC_URL` / `API_URL`.

---

## P2 : architecture et qualité

- ✅ *(corrigé : origine unique, voir le README)* **`localhost` et des IP codés en dur** partout : CORS ([server.ts:48](src/backend/server.ts#L48)) avec `10.3.2.7`, `172.18.0.2`…, URL `localhost:3000` dans le frontend, redirections OAuth. Le site ne fonctionne pas depuis une autre machine, ce qui est souvent testé en évaluation. Passer par des variables d'environnement.
- ✅ *(corrigé : origine unique, voir le README)* **Pas de reverse proxy.** Deux origines (`:3000` et `:3001`) obligent à gérer le CORS et les cookies cross-port. Un Nginx (ou un Fastify unique) qui sert le front et proxifie `/api` et `/ws` simplifierait tout.
- **Accès à la base** : enfer de callbacks `new Promise` + `db.run`, avec des `return` manquants. Passer à `better-sqlite3` (synchrone, simple) ou à un petit wrapper promisifié `run/get/all`.
- **Schéma** :
  - pas de migrations, et `addColumnToTable` est inutilisée ;
  - la colonne `twofa` mélange code 2FA et token CLI ;
  - `tournament_players.username` duplique `users.username` ;
  - les statuts sont des chaînes libres sans `CHECK` ;
  - aucun index sur `matches(tournament_id)`, `chat_messages(conversation_id)` ou `friendships(user_id, friend_id)` ;
  - les `CREATE TABLE` ne sont pas exécutés dans `db.serialize()` ;
  - les `process.on('SIGINT')` de [database.ts](src/backend/src/database.ts) appellent `process.exit` avant la fin de `close`.
- **Validation** : ajouter des schémas JSON Fastify (body, params, réponse) sur toutes les routes. Cela règle aussi les types mensongers (`as {…}`).
- **Découpage** : [userRoutes.ts](src/backend/src/Routes/userRoutes.ts) fait plus de 1000 lignes et mélange auth, utilisateurs, amis et tournois. Séparer en `authRoutes`, `userRoutes`, `friendRoutes` et `tournamentRoutes`. Les fichiers de logique de jeu (`pongGameLoop`, `pongGameState`) n'ont rien à faire dans `Routes/`.
- **Nommage d'API incohérent** : `/AddFriend`, `/TwoFaIsActive`, `/getMatchHistory`, `/VerifyUserOnlineStatus`, POST pour des lectures. Adopter un style REST (`GET /users/me`, `POST /friends/requests`, etc.).
- **Codes HTTP fantaisistes** : 215, 501 (mauvais mot de passe), 510, 512, 408, 204 avec body, 401 pour un doublon (doit être 409).
- **Code mort et bruit** : des centaines de `//console.log`, des imports inutilisés (`access`, `error`, `errorMonitor`, `FireBaseToken`, `getMatchesByRound`…), une route `/debug/match/:id` laissée en place, du code commenté.
- **Fautes de frappe** : `PADDLE_WIDHT`, `Escpaeusername`, `startTournmentBtn`, `tournamendId`, `lastseen`/`lastSeen`.
- **Langue** : mélange FR/EN dans les messages d'erreur et l'UI. En choisir une, ou ajouter un vrai module i18n.
- **Frontend** : listeners globaux sur `window` (`onkeydown = null` au chargement du module), `alert()`, pas de nettoyage systématique entre les pages (sockets, intervals), duplication de `createMessageElement`. Les constantes de jeu sont dupliquées entre le front et le back : les partager.
- **Aucun test** (unitaires ou e2e) et aucun linter (ESLint, Prettier).

---

## P3 : infra et configuration

- **Données non persistées en prod** : la base SQLite (`dist/db`) et les uploads (`dist/src/Routes/uploads`) sont dans l'image, sans volume. Tout est perdu à chaque `docker compose up --build`. Ajouter des volumes nommés.
- Les uploads ne sont pas dans `.gitignore`, et un fichier Windows `alien-svgrepo-com.svg:Zone.Identifier` est versionné. Le supprimer.
- `npm run nuke` lance `docker system prune -af --volumes`, ce qui détruit **toutes** les ressources Docker de la machine. Limiter au projet avec `docker compose down -v --rmi local`.
- `npm run alias` modifie `~/.zshrc`. `setup.sh` crée des symlinks vers `~/Desktop/.env`, ce qui est très spécifique à une machine.
- `docker-compose.yml` duplique `env_file` et `environment` pour chaque variable : `env_file` suffit.
- En dev, l'image copie tout le dépôt **et** le monte en volume. Pas de `.dockerignore` : `node_modules`, `.git` et `certs` partent dans le contexte de build.
- Pas d'utilisateur non-root dans l'image, pas de healthcheck, pas de `restart:`.
- `package.json` :
  - `vite` est à la fois en `dependencies` et en `devDependencies` ;
  - `pm2`, `jwt-decode` et `axios` (inutilisé ?) sont en dépendances runtime ;
  - aucun script `build`, `lint` ou `test`.
- `tsconfig.json` inclut `src/backend/src/scripts/createBotUser.js`, qui n'existe pas. Le frontend n'a pas de tsconfig, donc pas de vérification de types dans le build Vite.
- Pas de `.env.example`. Le README liste `EMAIL_REMEMBER` sans dire à quoi elle sert.
- Pas de CI (GitHub Actions) pour lancer `tsc --noEmit`, le lint et les tests.

---

## Ordre de travail proposé

1. ✅ **Authentification centralisée** : un hook global `onRequest` qui vérifie le JWT sur tout `/api`, sauf une liste blanche (`/login`, `/register`, `/final-log`, OAuth, `/refreshToken`). Utiliser `request.user.id` partout et supprimer les `:id` « moi » (corrige 0.2, 0.4, 0.5 et 0.10).
2. **Supprimer ou réécrire `/CliToken`** et séparer les colonnes 2FA et CLI (0.1, 0.3, 0.9).
3. **DTO utilisateur public** sans champs sensibles (0.3).
4. **Échappement à l'affichage** dans tout le frontend et validation des uploads (0.8).
5. **Logique de partie et de tournoi côté serveur** : résultats écrits par la boucle de jeu, bracket calculé par le serveur (0.5, 0.6, P1 tournois).
6. **Corriger les crashs et les doubles réponses** (P1), avec des schémas Fastify et un wrapper DB promisifié.
7. **Une seule origine HTTPS** avec reverse proxy et variables d'environnement pour les URL (P1 HTTP/HTTPS, P2 localhost).
8. **IA conforme au sujet** (1 rafraîchissement/s, touches simulées) et physique de la balle.
9. Volumes Docker, `.dockerignore`, `.env.example`, puis nettoyage du code mort, du nommage et du lint.
10. Ajouter des tests sur les routes d'authentification et sur la boucle de jeu.
