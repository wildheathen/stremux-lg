# Proxy TV

Add-on per Stremio che gira **direttamente su una TV LG** con webOS e accesso root. Serve a vedere senza blocchi i
film molto pesanti (remux 4K da 80-100 GB) presi da un servizio debrid.

## Perché serve

L'app di Stremio passa il link `https` al lettore della TV, che scarica e decifra tutto con un solo core.
Misure del 25/12/2026 su una LG OLED55BX (webOS 5), con un film da circa 90 Mbps:

| | Risultato |
|---|---|
| Lettore della TV, `https` diretto | 52-60 Mbps durante il film, che si blocca di continuo |
| Proxy TV, una connessione | oltre 90 Mbps, ma blocchi quando la sorgente rallenta per qualche secondo |
| Proxy TV, tre connessioni e scorta | versione attuale |

## Come funziona

1. Proxy TV chiede le sorgenti agli add-on configurati e le ripropone a Stremio con il nome "Proxy TV".
2. Il link di ogni film punta a `http://127.0.0.1:7010`, cioè alla TV stessa.
3. Alla riproduzione scarica il film a blocchi da 4 MB su 3 connessioni, li decifra con OpenSSL, li rimette in ordine
   e li passa al lettore. Tiene fino a 96 MB di scorta (circa 8 secondi a 90 Mbps) e riapre le connessioni ferme.

Le connessioni parallele non superano i limiti del servizio debrid o della linea: se la velocità totale resta sotto
quella del film più a lungo della scorta, il film si ferma lo stesso.

Se la sorgente ha problemi:

- continua con l'indirizzo che funziona, anche se il link dell'add-on nel frattempo è scaduto;
- se non funziona più niente, richiede l'elenco agli add-on e continua con **lo stesso file** da un altro link. Servono
  nome e dimensione uguali: senza un'altra copia identica il film si ferma;
- mette in fondo all'elenco le sorgenti dei server che hanno dato errori negli ultimi 15 minuti. Lo impara dai film
  aperti, senza interrogare le altre sorgenti.

## Installazione

Serve l'accesso SSH come root (Homebrew Channel). Dal PC, con Git Bash:

```sh
./installa.sh root@<indirizzo della TV>
```

A mano: copiare `tv/server.js`, `tv/pagina.html` e `tv/start.sh` in `/home/root/tvfast/`, `tv/91-tvfast` in
`/var/lib/webosbrew/init.d/`, rendere eseguibili gli ultimi due e lanciare `/home/root/tvfast/start.sh`.

### Configurazione

1. Aprire `http://<indirizzo della TV>:7010`, incollare l'indirizzo dell'add-on (finisce con `manifest.json`) e salvare.
2. L'app LG non installa add-on in `http`, quindi va aggiunto dal PC. Aprire un collegamento temporaneo:

   ```sh
   ssh -N -L 127.0.0.1:7010:127.0.0.1:7010 root@<indirizzo della TV>
   ```

3. Su [Stremio Web](https://web.stremio.com/#/addons), con lo stesso account della TV, aggiungere
   `http://127.0.0.1:7010/manifest.json`. Poi chiudere il collegamento.
4. Sulla TV sincronizzare gli add-on e scegliere le sorgenti "Proxy TV".

## Sicurezza

- L'indirizzo dell'add-on può contenere la chiave del servizio debrid: resta in `/home/root/tvfast/data/`, leggibile
  solo dal programma, e non compare né nella pagina né nel registro. **Non va mai messo in questo repo.**
- Add-on e film rispondono solo alla TV stessa. Dalla rete di casa si apre la pagina di stato e configurazione,
  senza password: chi è collegato alla rete vede se c'è un film in corso e quanto è grande il file (mai il
  titolo) e può sostituire l'add-on, ma
  non leggere quello salvato.
- Quando un film rallenta, Proxy TV prova a collegarsi al router e a `1.1.1.1` per capire dove sta il problema. Non invia
  dati.
- Dopo l'avvio il programma lascia i privilegi di root. Se si chiude per un errore, `start.sh` lo riavvia dopo 3 secondi.

## Controlli e problemi

- **Pagina di stato**: `http://<indirizzo della TV>:7010`, da un telefono o un PC collegato alla rete di casa. Mostra
  a che punto è il film in GB, i grafici di scorta e velocità degli ultimi 10 minuti e gli ultimi problemi. I dati stanno
  in memoria e ripartono da zero con un altro film.
- Registro: `/tmp/tvfast.log`. Stato, dalla TV: `curl http://127.0.0.1:7010/stats`.
- "scorta finita per N s" nel registro: la sorgente non è bastata e il film può essersi fermato.
- "blocco ripreso: lenta" nel registro: una connessione si era fermata ed è stata riaperta.
- Le playlist `.m3u8` e i torrent non passano da Proxy TV: usare le sorgenti normali.
- Rimozione: `kill $(cat /tmp/tvfast.pid); rm /var/lib/webosbrew/init.d/91-tvfast; rm -r /home/root/tvfast`, poi
  disinstallare l'add-on da Stremio.

## Sviluppo

`node test/test.js`, `node test/guasti.js` e `node test/recupero.js` provano tutto con un add-on e un server finti. Il codice deve restare compatibile con **Node 8**,
quello della TV, e senza dipendenze.
