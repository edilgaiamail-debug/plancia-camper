# PLANCIA CAMPER — architettura iniziale

## Obiettivo
Piattaforma multiutente per monitoraggio e controllo dei dispositivi del camper, con piani FREE e PRO. Questo documento descrive la base progettuale: non attiva account, pagamenti, dispositivi o migrazioni.

## Confine di sicurezza
- Sviluppo isolato sul branch `feature/plancia-camper-platform`.
- La pagina e le API esistenti della Plancia Adria non vanno modificate.
- Nessuna credenziale, token o ID dispositivo personale va inserito nel codice condiviso.
- I segreti dei provider vanno conservati lato server in un secret store, cifrati e separati per utente/connessione.
- Ogni query e comando deve essere autorizzato sul proprietario della risorsa lato server; mai fidarsi di un `user_id` passato dal browser.
- Nessun comando di attuazione (prese, pompe, riscaldamento) sarà esposto finché non saranno implementati autorizzazione, conferma, audit e limiti di sicurezza.

## Componenti previsti
1. **Web app responsive/PWA**: iPhone, Android, iPad e desktop.
2. **Identità**: provider di autenticazione gestito, sessioni sicure, recupero account e verifica email.
3. **API applicativa**: endpoint autenticati per profilo, piano, dispositivi, letture e comandi.
4. **Database PostgreSQL**: utenti, abbonamenti, dispositivi, connessioni, layout e telemetria.
5. **Ingestion**: adapter separati per Victron/VRM, Tuya/SmartLife, MQTT, power station e sensori; ogni adapter avrà credenziali e mapping propri per utente.
6. **Billing**: checkout e webhook verificati; il piano viene aggiornato solo dopo conferma server-to-server del provider.
7. **Amministrazione**: strumenti operativi con ruoli, audit log e accesso minimo.

## Piani
### FREE
- Monitoraggio batterie tramite Victron SmartShunt.
- SOC, tensione, corrente, potenza/consumi e dati essenziali, nei limiti dei dati forniti dall'integrazione.
- Nessun comando remoto e nessuna integrazione PRO.

### PRO
- Tutte le funzioni FREE.
- Integrazioni aggiuntive compatibili: solare, power station, temperature/umidità, boiler, riscaldamento, frigorifero, prese, pompe e automazioni.
- Tutti i layout e personalizzazione.
- Prezzo concordato: 2,99 €/mese. Opzione annuale prevista, prezzo da definire.

## Modello dati
Lo schema SQL in `schema.sql` è una bozza logica PostgreSQL. Non va eseguito sul database esistente: prima occorre scegliere il provider database/auth, definire migrazioni, ruoli e policy RLS.

## Fasi di realizzazione
1. Fondazioni: database isolato, autenticazione, profilo e test di isolamento.
2. Piani e billing: FREE/PRO, webhook e gestione rinnovi/cancellazioni.
3. Prima integrazione: SmartShunt/Victron, con dati di test e poi collegamento utente.
4. Integrazioni PRO: adapter uno alla volta, senza riutilizzare credenziali personali.
5. Layout: preferenze salvate per utente, editor e anteprime.
6. Comandi: solo dopo controlli di sicurezza, conferme e audit.
7. Collaudo: test multiutente, permessi, errori, mobile/iPad e carico.

## Criteri di accettazione essenziali
- Un utente non può leggere, modificare o comandare risorse di un altro utente, neppure alterando ID o richieste API.
- Un utente FREE non può richiamare endpoint PRO aggirando l'interfaccia.
- Webhook billing firmati e idempotenti.
- Segreti mai restituiti al browser o scritti nei log.
- I dati dimostrativi sono marcati come tali e non confusi con telemetria reale.
- Nessuna modifica o deploy production della Plancia Adria senza autorizzazione esplicita.
