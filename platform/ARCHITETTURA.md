# PLANCIA CAMPER — architettura e stato del progetto

## Obiettivo
Piattaforma multiutente per monitoraggio e controllo dei dispositivi del camper, con piani FREE e PRO. Lo sviluppo della piattaforma è isolato sul branch `feature/plancia-camper-platform`; la Plancia Adria esistente e le sue API non vanno modificate né pubblicate in produzione senza autorizzazione esplicita.

## Stato verificato

### Frontend e autenticazione
- `platform/index.html`: pagina di presentazione con accesso e registrazione.
- `platform/app.html`: area personale responsive con login, registrazione, recupero password, camper, dispositivi, telemetria, realtime e scelta layout.
- Il client usa Supabase Auth con chiave publishable; nessuna service-role key deve essere inserita nel browser.
- Recupero password e redirect sono implementati nel codice, ma il flusso email va ancora collaudato sul dominio preview/produzione con URL redirect e SMTP configurati.
- La registrazione crea profilo, entitlement FREE e preferenze tramite trigger database `on_plancia_auth_user_created`. Il trigger è presente; il flusso completo va verificato con un account di test concordato.

### Backend e database
Progetto Supabase esistente: `plancia-camper`, regione `eu-central-1`. Le tabelle attualmente verificate sono:
- `profiles`: profilo associato a `auth.users`.
- `entitlements`: piano e stato dell'utente.
- `campers`: camper di proprietà dell'utente.
- `devices`: dispositivi associati ai camper.
- `telemetry`: letture dei dispositivi.
- `layouts` e `user_preferences`: layout e preferenze.
- `device_ingest_tokens`: hash dei token di ingest per dispositivo.
- `private.device_credentials`: credenziali cifrate dei dispositivi, non esposte al client.

RLS risulta attivo sulle tabelle controllate. Le policy `devices_plan_insert` / `devices_plan_update` e `layouts_plan_insert` / `layouts_plan_update` applicano sia la proprietà sia i limiti FREE/PRO: FREE può creare/aggiornare solo dispositivi `battery` con provider Victron/SmartShunt ammesso e il layout `adria-1989`; PRO può usare tutte le categorie e i layout. Le policy SELECT mantengono l'isolamento per proprietario. Gli entitlement sono leggibili dal rispettivo utente e non aggiornabili dal client.

### Ingestion
È documentato e implementato un endpoint HTTP di ingest con token casuale per dispositivo, memorizzato come hash e mostrato una sola volta. Il bridge MQTT è un esempio che inoltra messaggi già normalizzati all'endpoint HTTPS: non decodifica da solo i protocolli proprietari dei produttori.
- Endpoint e formato: vedere `DEVICE_INGEST.md`.
- Non considerare già operative le integrazioni dirette Victron/VRM, Tuya/SmartLife, FOSSiBOT o MQTT proprietario.
- Non riutilizzare il token personale VRM o credenziali del camper del proprietario del progetto per gli account degli altri utenti.

## Piani e regole di prodotto

### FREE
- Monitoraggio batteria tramite SmartShunt/Victron, nei limiti dei dati effettivamente disponibili.
- Metriche essenziali: stato di carica (SOC), tensione, corrente, potenza e ultimo aggiornamento.
- Stato connessione/qualità dato e indicazione esplicita di dati non aggiornati.
- Nessun comando remoto e nessuna integrazione PRO.

### PRO
- Tutte le funzioni FREE.
- Integrazioni aggiuntive compatibili: solare, power station, temperatura/umidità, boiler, riscaldamento, frigorifero, prese, pompe e automazioni.
- Tutti i layout e personalizzazione.
- Prezzo ipotizzato: 2,99 €/mese; da confermare prima di configurare pagamenti reali. Prezzo annuale da definire.

## Gating FREE/PRO — implementazione presente, test da completare

La migration `enforce_free_pro_device_and_layout_policies` è stata applicata al progetto esistente e le policy sono state verificate nel database:
- `devices_owner_select`: lettura dei dispositivi del proprio camper.
- `devices_plan_insert` e `devices_plan_update`: FREE limitato a categoria `battery` e provider Victron/SmartShunt ammessi; PRO può usare le altre categorie.
- `layouts_owner_select`: lettura dei propri layout.
- `layouts_plan_insert` e `layouts_plan_update`: FREE limitato a `adria-1989`; PRO può usare tutti i layout.

Le Edge Functions attive applicano il controllo del piano:
- `create-device-ingest-token` — versione 3, `verify_jwt=true`: autentica l'utente, verifica ownership e entitlement, poi applica le regole del piano.
- `generate-demo-telemetry` — versione 4, `verify_jwt=true`: autentica l'utente, verifica ownership, piano e modalità demo.
- `ingest-device-telemetry` — versione 3, `verify_jwt=false`: autentica internamente il token dispositivo, verifica il piano del proprietario e rifiuta l'ingest se il piano non consente quel dispositivo.

Il frontend mostra ora le limitazioni FREE/PRO e disabilita le categorie, i provider e i layout non disponibili nel piano FREE. Il controllo frontend è solo informativo: la protezione effettiva resta su RLS e Edge Functions.

### Verifiche e limiti ancora aperti
- Deploy delle tre Edge Functions confermato; non è stato eseguito un test end-to-end con account reale.
- Nessun account di prova è stato creato.
- Il trigger di creazione profilo/entitlement è presente ma va collaudato con registrazione reale.
- Il flusso email e recupero password richiede configurazione/verifica URL redirect e SMTP.
- Il gating non va considerato collaudato finché non vengono eseguiti test con account FREE e PRO e tentativi di bypass.
- Gli advisor Supabase hanno segnalato tabelle RLS senza policy per `public.device_ingest_tokens` e `private.device_credentials`. La verifica dei privilegi ha confermato che `anon` e `authenticated` non hanno SELECT/INSERT/UPDATE/DELETE; `service_role` ha i privilegi completi su `device_ingest_tokens`. Su `private.device_credentials` i tre ruoli verificati non hanno privilegi diretti. Le tabelle restano quindi non accessibili direttamente ai client; verificare l'eventuale uso futuro di `device_credentials` tramite backend prima di abilitarlo.

## Verifica sicurezza database ed Edge Functions — 30 dicembre 2026

Controllo RLS ripetuto direttamente su `pg_policies`: le tabelle esposte hanno policy di lettura/proprietà e, per devices/layouts, policy di scrittura legate al piano. Non sono emerse policy permissive aggiuntive sulle tabelle controllate. `telemetry` espone SELECT al proprietario tramite devices/campers; l'ingest scrive tramite backend privilegiato.

Controllo privilegi diretti:
- `public.device_ingest_tokens`: `anon` e `authenticated` non hanno SELECT/INSERT/UPDATE/DELETE; `service_role` ha i privilegi necessari.
- `private.device_credentials`: i ruoli `anon`, `authenticated` e `service_role` verificati non hanno privilegi diretti. La tabella non è attualmente usata dalle funzioni di ingest verificate; prima di usarla va definito un accesso backend esplicito e minimo.
- Gli advisor continuano a segnalare due INFO `rls_enabled_no_policy` per queste tabelle. L'avviso è coerente con tabelle volutamente non accessibili direttamente; non sono state aggiunte policy permissive solo per silenziare il controllo.

Verifiche del codice Edge Function:
- `create-device-ingest-token`: sessione verificata con `auth.getUser`, lettura device con client utente/RLS, entitlement verificato prima di creare il token.
- `generate-demo-telemetry`: sessione e device verificati con client utente/RLS, entitlement e flag demo verificati; cooldown di 15 secondi.
- `ingest-device-telemetry`: token `pc1_` verificato tramite hash SHA-256, credenziale attiva, device/camper/owner recuperati lato server, entitlement del proprietario verificato prima dell'inserimento; payload limitato a 16 KB e 20 metriche.
- Le funzioni risultano ACTIVE nelle versioni documentate. La verifica del sorgente non equivale a test runtime end-to-end.

Rischi/residui aperti:
1. L'endpoint di ingest non ha ancora un rate limit distribuito per token/IP; il limite dimensione/numero metriche non sostituisce un rate limit.
2. CORS dell'endpoint di ingest usa origine `*`. L'autorizzazione si basa sul token segreto del dispositivo, non sui cookie browser; per un gateway server-to-server è accettabile come configurazione iniziale, ma prima di esporre un client web diretto va ristretto.
3. Il test di accesso incrociato, token revocato, downgrade PRO→FREE e scadenza entitlement richiede account e dispositivi di test; non è stato eseguito.
4. Le policy UPDATE non offrono una policy DELETE per devices/layouts; la UI non presenta cancellazione. Se si aggiungerà la cancellazione, definire policy ownership esplicita e comportamento sui token.
5. Le preferenze layout verificano ownership del layout ma non il piano. La UI FREE forza Adria 1989 e la policy blocca la creazione/modifica di layout non ammessi; in un successivo hardening va aggiunta una verifica server-side anche sul riferimento `active_layout_id` per impedire riferimenti residui a layout PRO dopo downgrade.

## Specifiche VRM verificate — 30 dicembre 2026

La documentazione ufficiale Victron VRM API v2 è stata consultata:
- Base URL: `https://vrmapi.victronenergy.com/v2`.
- Gli endpoint che richiedono autenticazione usano l'header `x-authorization`.
- Il formato attuale per i Personal Access Token è `Token <token_value>`; i Bearer token sono indicati da Victron come deprecati dal 1 giugno 2026. La nuova integrazione deve quindi usare access token personali, non login con email/password e non il vecchio Bearer.
- I token personali si creano nell'account VRM dell'utente; vanno richiesti separatamente per ogni utente e conservati soltanto lato server.
- Limite documentato predefinito: finestra mobile di 200 richieste, con rimozione di una richiesta ogni 0,33 secondi (circa 3 richieste al secondo in media). Gestire HTTP 429 e rispettare `Retry-After`.
- Victron precisa che l'API è pubblicamente documentata ma non offre supporto ordinario agli sviluppatori terzi, salvo casi specifici. È quindi necessario progettare retry, diagnostica e fallback senza dipendere da garanzie di supporto.

Conseguenze per l'implementazione:
1. Integrare un flusso di collegamento per utente che chieda di creare un Personal Access Token VRM e lo invii al backend in modo sicuro.
2. Cifrare il token a riposo e associare ogni credenziale al proprietario; non usare il token VRM personale del proprietario della piattaforma per gli altri account.
3. Verificare tramite API l'identità/account e le installazioni effettivamente accessibili dall'utente, poi permettergli di selezionare la propria installazione.
4. Recuperare i dati SmartShunt dai diagnostici/statistiche dell'installazione e normalizzare SOC, tensione, corrente e potenza; verificare sul campo i nomi/ID diagnostici effettivi per i diversi GX/SmartShunt.
5. Polling server-side prudente, cache e aggiornamento differenziale; rispettare il limite API e il `Retry-After`.
6. Testare con un account VRM separato e un impianto reale prima di dichiarare supportata l'integrazione.

Fonte primaria: documentazione ufficiale [Victron VRM API](https://vrm-api-docs.victronenergy.com/). La documentazione riporta anche il limite richieste e il formato del token.

## Modello dati proposto per collegamenti VRM multiutente

Il database corrente non contiene ancora una relazione account VRM→utente. `private.device_credentials` è legata a `device_id` e non va riutilizzata per conservare un token che appartiene all'account VRM e può autorizzare più installazioni.

Struttura predisposta sul database il 30 dicembre 2026:
- `public.vrm_connections`: una riga per utente, con `user_id` univoco, `vrm_user_id`, stato connessione, installazione selezionata, timestamp ultimo sync ed eventuale codice errore non sensibile.
- Token VRM cifrato nella colonna `token_ciphertext`, con versione chiave; mai token in chiaro in tabelle accessibili al browser, log o telemetria.
- RLS attivo; `anon` e `authenticated` non hanno privilegi SELECT/INSERT/UPDATE/DELETE. Solo `service_role` ha i privilegi CRUD, per l'uso dalle Edge Functions.
- Cifratura applicativa AES-GCM in Edge Function con chiave indipendente conservata nei Supabase Function Secrets (es. `VRM_TOKEN_ENCRYPTION_KEY`), generata casualmente e codificata base64. La chiave non va committata né mostrata al client.
- La funzione di collegamento verifica il Personal Access Token con una chiamata di sola lettura a VRM prima di salvarlo. Una funzione separata restituisce all'utente soltanto l'elenco delle installazioni accessibili e gli consente di scegliere quella corretta.
- L'associazione tra installazione e device batteria va registrata con identificatore VRM e camper proprietario; la selezione non deve accettare ID installazione non appartenenti all'account collegato.

La tabella è stata creata con migration `create_server_only_vrm_connections` e i privilegi sono stati verificati direttamente su PostgreSQL. La chiave di cifratura non è ancora stata configurata e non è stata implementata alcuna funzione di collegamento: la connessione VRM non è ancora utilizzabile. Il progetto Supabase ha inoltre una modifica di ottobre 2026: nuove tabelle in `public` possono non essere esposte automaticamente al Data API; i segreti resteranno nello schema `private` e non verranno esposti al browser.

### Flusso di collegamento previsto
1. L'utente apre "Collega Victron VRM" e incolla il proprio Personal Access Token creato nel portale VRM.
2. Il browser invia il token direttamente a una Edge Function autenticata; la funzione verifica JWT Supabase e piano FREE attivo.
3. Il backend valida il token presso Victron usando `x-authorization: Token <token>`, ricava l'identità e le installazioni consentite.
4. Il token viene cifrato AES-GCM e memorizzato soltanto lato server. La risposta al browser non contiene mai il token.
5. L'utente sceglie l'installazione e il dispositivo SmartShunt/batteria; il backend verifica che l'installazione appartenga alla connessione.
6. Il worker/polling server-side legge i diagnostici, normalizza i dati e scrive in `telemetry`; errori 401/403 marcano la connessione da riconnettere, 429 rispetta `Retry-After`.

## Integrazione SmartShunt — progettazione necessaria
La prima integrazione FREE sarà SmartShunt/Victron. Prima di scrivere il connettore bisogna definire il percorso reale dei dati:
- verificare quali apparati Victron dell'utente finale rendono il dato SmartShunt disponibile su VRM (ad esempio tramite GX/GlobalLink, se compatibile);
- definire un collegamento Victron per singolo utente, con autorizzazione/credenziali indipendenti;
- verificare le API e le condizioni di accesso attuali di VRM; non presumere che esista OAuth o che un token personale possa essere riutilizzato;
- custodire i segreti esclusivamente lato server, cifrati e separati per connessione/utente;
- normalizzare SOC, voltage, current e power nel formato telemetria comune;
- gestire frequenza di aggiornamento, dato obsoleto, errori API, revoca e disconnessione;
- non promettere connessione Bluetooth diretta dal browser nella prima versione.

L'endpoint di ingest con token per dispositivo può essere una via alternativa solo se esiste un gateway affidabile che legge il dato Victron e lo invia in modo autenticato.

## Architettura prevista
1. **Web app/PWA responsive**: iPhone, Android, iPad e desktop.
2. **Identità**: Supabase Auth, verifica email, sessioni e recupero account.
3. **Database**: PostgreSQL/Supabase con RLS e policy owner-based.
4. **API/Edge Functions**: validazione sessione, proprietà, piano, provider e payload lato server.
5. **Adapter**: connettori separati per Victron/VRM, Tuya/SmartLife, MQTT e FOSSiBOT.
6. **Billing**: checkout e webhook firmati, idempotenti e server-to-server; entitlement aggiornato solo dopo conferma del provider.
7. **Audit e sicurezza**: log delle operazioni sensibili, revoca credenziali, limiti di frequenza e gestione errori.

## Layout
L'utente deve poter scegliere il layout disponibile per il proprio piano. Adria 1989, Modern, Sport e Classic sono le varianti previste; la disponibilità effettiva va applicata anche lato server, non soltanto nel selettore UI. La plancia Adria esistente resta separata dalla piattaforma.

## Comandi remoti
Non esporre comandi per prese, pompe, boiler o riscaldamento finché non sono implementati:
- autorizzazione server-side e verifica piano;
- verifica proprietà e stato del dispositivo;
- conferma esplicita dell'utente e protezioni contro attivazioni accidentali;
- audit log, timeout, gestione esito e limiti di sicurezza.

## Pagamenti
Stripe va implementato prima in modalità test. Checkout, webhook firmati e idempotenza devono essere lato server. Nessun pagamento live o prezzo definitivo senza approvazione esplicita. L'entitlement non deve essere aggiornabile dal browser.

## Fasi successive
1. Chiudere l'audit RLS/Edge Functions e implementare gating FREE/PRO lato server.
2. Definire e realizzare l'adapter Victron/SmartShunt per utente, dopo aver verificato il percorso dati supportato.
3. Realizzare la plancia FREE con dati reali, stato aggiornamento e gestione errori.
4. Collaudare registrazione, login e recupero password su preview.
5. Aggiungere integrazioni PRO una alla volta, con credenziali isolate per utente.
6. Completare layout, billing in test e comandi remoti protetti.
7. Eseguire test multiutente, sicurezza, responsive e stabilità prima del rilascio.

## Criteri di accettazione
- Un utente non può leggere, modificare o comandare risorse di un altro utente, neppure alterando ID o richieste API.
- Un utente FREE non può ottenere funzioni PRO chiamando direttamente database o Edge Functions.
- Gli entitlement sono modificati solo da backend fidato.
- Token e segreti non vengono restituiti al browser né scritti nei log.
- I dati demo sono sempre marcati come sintetici e non confusi con telemetria reale.
- I dati batteria mostrano timestamp e stato di aggiornamento.
- Nessuna modifica o deploy production della Plancia Adria senza autorizzazione esplicita.


### Connettore VRM — codice predisposto

Il sorgente della Edge Function `connect-vrm` è stato aggiunto in `platform/supabase/functions/connect-vrm/index.ts` sul branch di sviluppo. La funzione:
- richiede un JWT Supabase valido e controlla che il piano sia attivo;
- verifica il Personal Access Token con `GET /v2/users/me` e `X-Authorization: Token …`;
- recupera le installazioni da `GET /v2/users/{idUser}/installations`;
- cifra il token con AES-256-GCM (chiave raw da 32 byte codificata Base64) e lo salva solo nella tabella server-only;
- restituisce al browser esclusivamente l'elenco installazioni e lo stato del collegamento.

Prima del deploy:
1. Generare una chiave casuale da 32 byte e codificarla in Base64, senza inserirla nel repository.
2. Configurare il secret `VRM_TOKEN_ENCRYPTION_KEY` in Supabase → Edge Functions → Secrets.
3. Verificare che i secret Supabase server-side richiesti siano disponibili.
4. Eseguire i test con un account VRM dedicato e poi distribuire la funzione.

La funzione non è stata ancora deployata: senza il secret di cifratura risponde intenzionalmente con HTTP 503. Non è stato eseguito alcun test con token VRM reale.


### UI VRM e selezione installazione

L'area personale include ora i controlli per inserire il Personal Access Token, avviare la verifica, visualizzare le installazioni restituite da Victron e selezionarne una. Il campo token viene svuotato al termine della richiesta e non viene salvato in localStorage/sessionStorage.

Sono stati aggiunti i sorgenti:
- `connect-vrm`: verifica token, recupera installazioni, cifra e salva il token.
- `get-vrm-connection`: restituisce soltanto lo stato e i metadati non segreti del collegamento.
- `select-vrm-installation`: ricontrolla che l'installazione appartenga all'account VRM collegato prima di salvarla.

La colonna `selected_installation_name` è stata aggiunta al database per conservare il nome mostrato in UI. Nessuna di queste tre funzioni è ancora stata deployata. La UI non è quindi attiva in produzione e non è stata eseguita una prova end-to-end.


È stato aggiunto anche `disconnect-vrm`: dopo conferma dell'utente elimina dal database server-only la connessione VRM associata al suo account. Il pulsante di disconnessione nell'area personale richiama questa funzione. Il token cifrato viene eliminato insieme alla riga; nessun token viene restituito al browser.
