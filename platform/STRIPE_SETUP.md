# Stripe — integrazione prevista per Plancia Camper

## Prezzi concordati
- FREE: 0 €.
- PRO mensile: 2,99 €/mese.
- PRO annuale: opzione prevista, prezzo da definire prima di attivarla.

## Flusso sicuro
1. Il browser chiama un endpoint server autenticato per avviare il checkout.
2. Il server ricava l'utente dalla sessione Supabase verificata; non accetta un user_id arbitrario dal browser.
3. Il server crea/riusa il customer Stripe e crea una Checkout Session per un Price ID configurato lato server.
4. Stripe torna a una pagina di conferma, ma il ritorno del browser NON attiva il piano.
5. Stripe invia un webhook firmato all'endpoint server.
6. Il server verifica la firma con il webhook signing secret, deduplica event.id in stripe_webhook_events e aggiorna subscriptions.
7. Le API verificano il piano dal database prima di ogni funzione PRO. Nascondere un pulsante nella UI non è un controllo di sicurezza.

## Variabili server-side da configurare in Vercel Preview
- SUPABASE_URL
- SUPABASE_ANON_KEY (può essere pubblica nel client, ma le policy RLS restano obbligatorie)
- SUPABASE_SERVICE_ROLE_KEY (solo server, mai nel browser)
- STRIPE_SECRET_KEY (solo server)
- STRIPE_WEBHOOK_SECRET (solo server)
- STRIPE_PRO_MONTHLY_PRICE_ID
- STRIPE_PRO_ANNUAL_PRICE_ID (solo quando il prezzo annuale sarà deciso)

Non incollare mai questi valori in chat, GitHub o file del repository. Inserirli direttamente nelle impostazioni del progetto Vercel di anteprima, solo dopo aver creato il progetto Supabase/Stripe dedicato.

## Cose da completare prima di attivare pagamenti
- Definire prezzo annuale e condizioni di rinnovo/cancellazione.
- Configurare webhook e testare eventi duplicati, ritardati e fuori ordine.
- Verificare gestione IVA, fatturazione e obblighi per il mercato in cui il servizio verrà venduto.
- Eseguire test end-to-end in modalità Stripe test; nessun addebito reale.
- Non attivare Stripe live finché il proprietario non autorizza esplicitamente il rilascio.

## Stato
Questo file è una specifica operativa. Non crea un account Stripe, non collega un account Supabase e non attiva pagamenti.
