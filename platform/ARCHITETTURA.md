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

RLS risulta attivo sulle tabelle controllate. Le policy attuali applicano l'isolamento per proprietario su camper, dispositivi, telemetria, layout e preferenze; gli entitlement sono leggibili dal rispettivo utente. Questo isolamento non equivale ancora a un controllo FREE/PRO.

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

## Punto di sicurezza da risolvere prima del rilascio
Le policy RLS attualmente verificate garantiscono la proprietà delle risorse, ma non applicano ancora il piano dell'utente. Il frontend può mostrare o nascondere funzioni, ma questo non impedisce a un utente FREE di tentare richieste dirette al database o alle Edge Functions.
Prima di rendere disponibile la piattaforma occorre:
1. applicare un controllo server-side del piano per creazione/modifica dei dispositivi e per ogni endpoint di integrazione;
2. consentire al piano FREE solo dispositivi batteria compatibili con SmartShunt/Victron;
3. negare sul server le categorie, i provider, i token e gli endpoint PRO agli utenti FREE;
4. impedire che l'utente modifichi direttamente il proprio entitlement;
5. verificare ownership e piano in ogni Edge Function, senza fidarsi di `user_id`, categoria o provider inviati dal browser;
6. aggiungere test automatici per tentativi di bypass, accesso incrociato tra utenti e token revocati.

Audit Edge Functions completato: `create-device-ingest-token` verifica sessione e proprietà del dispositivo ma non controlla il piano; `generate-demo-telemetry` verifica sessione, proprietà e flag demo ma non controlla il piano; `ingest-device-telemetry` autentica il token del dispositivo e valida il payload ma non verifica il piano o la categoria del dispositivo. La policy RLS `devices_owner_all` applica la proprietà del camper ma non limita l'inserimento/modifica in base all'entitlement. Quindi il gate FREE/PRO è attualmente incompleto sia per il database sia per gli endpoint.\n\nNon considerare il gating FREE/PRO completo finché i controlli server-side e i test non sono superati.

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
