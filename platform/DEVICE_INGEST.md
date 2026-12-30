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

Sono accettate da 1 a 20 letture per richiesta. I valori numerici devono essere finiti e compresi nell'intervallo ±1.000.000.000; i valori testuali hanno massimo 200 caratteri; le unità massimo 20 caratteri.

## Sicurezza e limiti attuali

- Token casuale di 256 bit, mostrato una sola volta e memorizzato come hash.
- La creazione del token richiede una sessione valida e verifica la proprietà del dispositivo tramite RLS.
- Le credenziali possono essere revocate rigenerando il token; il precedente smette di funzionare.
- Il token va trattato come una password: non inserirlo in app pubbliche, repository, screenshot o log.
- L'endpoint HTTP non implementa ancora un rate limit distribuito per dispositivo. Il limite di 20 letture per richiesta è una validazione del payload, non una protezione completa contro abusi.
- Per MQTT, Victron VRM, Tuya/Smart Life e FOSSiBOT occorrono adapter specifici e test con account/dispositivi reali. Nessuna di queste integrazioni è da considerare già operativa.
- I comandi remoti verso prese, pompe, boiler o riscaldamento non sono esposti da questo endpoint.
