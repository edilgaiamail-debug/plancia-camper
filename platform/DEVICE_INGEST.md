# Collegamento dispositivi — PLANCIA CAMPER

## Stato

È disponibile un endpoint HTTP autenticato tramite token dedicato per dispositivo. Non è ancora un broker MQTT e non collega automaticamente Victron, Tuya o FOSSiBOT: per questi sistemi serve un adapter che trasformi i loro messaggi nel formato HTTP qui sotto.

## Ottenere la credenziale

1. Accedere all'area personale.
2. Aprire il camper e registrare il dispositivo.
3. Premere **Crea token di collegamento**.
4. Copiare e conservare il token: viene mostrato una sola volta.
5. Se viene generato un nuovo token per lo stesso dispositivo, quello precedente viene sostituito.

Il database conserva soltanto l'hash SHA-256 del token. La tabella delle credenziali non concede accesso diretto ai ruoli anonimo o autenticato; le Edge Functions la leggono e aggiornano lato server.

## Endpoint

`POST https://nqonowrqrcetfipxxtux.supabase.co/functions/v1/ingest-device-telemetry`

Header:

```http
Authorization: Bearer pc1_<token>
Content-Type: application/json
```

Body:

```json
{
  "metrics": [
    { "metric": "state_of_charge", "value_numeric": 82.4, "unit": "%" },
    { "metric": "voltage", "value_numeric": 13.28, "unit": "V" },
    { "metric": "current", "value_numeric": -2.1, "unit": "A" }
  ]
}
```

Risposta accettata: HTTP 202 con `ok: true` e numero di letture accettate.

## Metriche ammesse

`state_of_charge`, `voltage`, `current`, `power`, `solar_power`, `temperature`, `humidity`, `output_power`, `input_power`, `frequency`, `energy`, `status`, `runtime`, `water_level`.

Sono accettate da 1 a 20 letture per richiesta, con una sola occorrenza per metrica in ciascun invio. La richiesta non può superare 16 KB. Ogni lettura deve contenere esattamente un valore numerico oppure testuale. I valori numerici devono essere finiti e compresi nell'intervallo ±1.000.000.000; i valori testuali hanno massimo 200 caratteri; le unità massimo 20 caratteri.

## Sicurezza e limiti attuali

- Token casuale di 256 bit, mostrato una sola volta e memorizzato come hash.
- `create-device-ingest-token` (versione 3, JWT richiesto), `generate-demo-telemetry` (versione 4, JWT richiesto) e `ingest-device-telemetry` (versione 3, token dispositivo verificato internamente) risultano deployate e ACTIVE.
- Le tre funzioni verificano il piano e applicano i limiti FREE/PRO anche lato server. L'ingest disattiva il token e rifiuta le letture quando il piano del proprietario non consente più il dispositivo.
- Il controllo frontend dei piani è una guida visiva, non un confine di sicurezza: RLS ed Edge Functions applicano i vincoli effettivi.
- Il deploy è verificato, ma non è ancora stato eseguito un collaudo end-to-end con account FREE e PRO reali.
- La creazione del token richiede una sessione valida, verifica la proprietà del dispositivo tramite RLS e controlla l'entitlement: FREE è limitato a batteria + provider Victron/SmartShunt ammesso; PRO può usare tutte le categorie.
- Le credenziali possono essere revocate rigenerando il token; il precedente smette di funzionare.
- Il token va trattato come una password: non inserirlo in app pubbliche, repository, screenshot o log.
- L'endpoint HTTP non implementa ancora un rate limit distribuito per dispositivo. Il limite di 20 letture e 16 KB per richiesta è una validazione del payload, non una protezione completa contro abusi.
- Per MQTT, Victron VRM, Tuya/Smart Life e FOSSiBOT occorrono adapter specifici e test con account/dispositivi reali. Nessuna di queste integrazioni è da considerare già operativa.
- Le nuove letture vengono rese disponibili tramite Supabase Realtime; la dashboard si aggiorna automaticamente per i dispositivi del camper selezionato, nel rispetto delle policy RLS.
- I comandi remoti verso prese, pompe, boiler o riscaldamento non sono esposti da questo endpoint.

## Bridge MQTT generico

È disponibile un bridge Node.js di esempio in [platform/mqtt-bridge/bridge.mjs](./mqtt-bridge/bridge.mjs). Si collega a un broker MQTT già esistente, ascolta un topic e inoltra i messaggi all'endpoint HTTPS. Non legge direttamente protocolli proprietari Victron, Tuya o FOSSiBOT: il publisher sul topic deve già convertire i dati nel formato standard.

Requisiti: Node.js 20 o superiore e un broker MQTT raggiungibile. Nella cartella del bridge:

```sh
npm init -y
npm install mqtt
```

Configurare le variabili d'ambiente (non inserirle nel repository):

```sh
export MQTT_URL='mqtts://broker.example:8883'
export MQTT_USERNAME='utente'
export MQTT_PASSWORD='password'
export MQTT_TOPIC='camper/dispositivo/telemetry'
export DEVICE_INGEST_TOKEN='pc1_<token>'
node bridge.mjs
```

Il messaggio MQTT deve avere questa struttura:

```json
{
  "metrics": [
    { "metric": "state_of_charge", "value_numeric": 82.4, "unit": "%" },
    { "metric": "voltage", "value_numeric": 13.28, "unit": "V" }
  ]
}
```

Il bridge serializza gli invii e usa QoS 1 per la sottoscrizione. In questa versione gli errori d'invio vengono registrati e il messaggio fallito non viene messo in una coda persistente: non va ancora considerato un servizio di produzione resiliente. Proteggere broker, credenziali e token; usare TLS (`mqtts://`) quando disponibile.