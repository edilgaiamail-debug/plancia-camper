# Plancia Camper — integrazione dispositivi

Questa guida descrive l'endpoint di acquisizione telemetria già presente nel backend Plancia Camper. È pensato per un bridge compatibile (per esempio ESP32, gateway MQTT o software sul camper) che invia misure via HTTPS.

## Prima di iniziare

1. Crea un account Plancia Camper e registra un camper.
2. Registra il dispositivo nel camper. Per il piano FREE sono ammessi solo dispositivi batteria con provider Victron/SmartShunt; gli altri dispositivi richiedono PRO.
3. Nella scheda del dispositivo premi **Crea credenziale API**.
4. Copia subito il token: viene mostrato una sola volta. Se lo perdi, genera una nuova credenziale.
5. Configura il tuo bridge per inviare richieste POST all'endpoint qui sotto.

La credenziale è specifica per un dispositivo. Non inserirla in pagine pubbliche, repository, screenshot o log. Non è un token Victron o Tuya e non collega da sola un servizio cloud.

## Endpoint

`POST https://nqonowrqrcetfipxxtux.supabase.co/functions/v1/ingest-device-telemetry`

Header obbligatori:

- `Content-Type: application/json`
- `Authorization: Bearer pc1_<token-generato-dalla-plancia>`

Esempio di corpo:

```json
{
  "metrics": [
    { "metric": "voltage", "value_numeric": 13.2, "unit": "V" },
    { "metric": "state_of_charge", "value_numeric": 87, "unit": "%" },
    { "metric": "current", "value_numeric": -2.4, "unit": "A" }
  ]
}
```

Ogni elemento deve contenere **un solo** campo valore: `value_numeric` oppure `value_text`. Non inviare entrambi. Ogni richiesta accetta da 1 a 20 metriche, senza duplicati, e il corpo non può superare 16 KB.

## Metriche attualmente accettate

`state_of_charge`, `voltage`, `current`, `power`, `solar_power`, `temperature`, `humidity`, `output_power`, `input_power`, `frequency`, `energy`, `status`, `runtime`, `water_level`.

Usa unità coerenti con il dato, per esempio `V`, `A`, `W`, `%`, `°C`, `kWh`. Il backend registra l'unità inviata; non converte automaticamente i valori.

## Risposte

- `202`: letture accettate; la risposta include `accepted` e `device_id`.
- `400`: JSON, metrica o valore non valido.
- `401`: token errato, revocato o dispositivo non disponibile.
- `403`: il piano non abilita quel dispositivo.
- `413`: richiesta troppo grande.
- `500`: errore interno di acquisizione.

## Sicurezza e limiti

- Il token viene conservato nel backend come hash SHA-256; il valore originale viene mostrato una sola volta al momento della creazione.
- Le letture ricevute dall'endpoint sono registrate come dati reali di acquisizione (`is_demo: false`). Invia solo misure effettivamente rilevate dal dispositivo.
- Il backend controlla token, dispositivo, proprietario del camper e piano prima di salvare.
- Non inviare dati personali o segreti nei campi metriche.
- Revoca o sostituisci una credenziale se sospetti che sia stata esposta.

## Cosa non fa ancora questa API

L'endpoint riceve misure da un bridge che hai già configurato. Non effettua da solo il pairing Bluetooth FOSSiBOT, non accede al cloud Tuya/Smart Life, non apre una connessione MQTT verso il tuo broker e non sincronizza automaticamente i dati VRM. Queste integrazioni richiedono connettori specifici, che non vanno confusi con la semplice registrazione del dispositivo.
