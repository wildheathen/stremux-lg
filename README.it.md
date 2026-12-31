# Stremux per LG

[English](README.md) | **Italiano**

Un proxy che gira **sulla TV LG** e fa vedere in Stremio i remux 4K più pesanti senza blocchi.

Se i file grandi si bloccano sulla TV ma lo stesso link va bene sul PC, questo add-on serve proprio a quello. Non c'è nessun PC,
NAS o altro dispositivo da lasciare acceso.

![Pagina di stato con la posizione del film, la scorta e la velocità](docs/status.png)

**Cosa serve**

- una TV LG con webOS e **root**, con [Homebrew Channel](https://www.webosbrew.org). Nelle sue impostazioni attivare
  **SSH Server**, poi riavviare la TV;
- Node 8 o successivo sulla TV (lo controlla l'installazione);
- l'app ufficiale di Stremio e un add-on che fornisce link `https` diretti, per esempio tramite un servizio debrid. I torrent
  e le playlist `.m3u8` non passano da Stremux.

> Provato finora su **una sola TV**: vedere [TV provate](#tv-provate).

## Perché serve

Stremio passa il link `https` al lettore della TV, che scarica e decifra tutto con un solo core. Misure sulla OLED55BX con un
film da circa 90 Mbps:

| | Risultato |
|---|---|
| Lettore della TV, `https` diretto | 52-60 Mbps durante il film: si blocca di continuo |
| Stremux | 96 Mbps di media in 7 minuti: nessun blocco |

Non rende più veloci la linea o il servizio debrid. Se la loro velocità totale resta sotto quella del film più a lungo di quanto
dura la scorta, il film si ferma lo stesso.

## TV provate

| Modello | webOS | Node | Collegamento | Prova fatta | Stremux |
|---|---|---|---|---|---|
| OLED55BX | 5.6 | 8.12.0 | Cavo | Nessun blocco: un film da 59 GB, oltre 2 ore a circa 58 Mbps | 1.3.0 |

Per aggiungere la propria TV, se funziona, usare il modulo
[It works on my TV](https://github.com/wildheathen/stremux-lg/issues/new?template=works.yml) (in inglese).

## Installazione

Si fa tutto da un PC collegato alla stessa rete di casa della TV, in una sola finestra del terminale (**Terminale** su macOS e
Linux, **PowerShell** su Windows). Servono circa cinque minuti.

1. Collegarsi alla TV. La parte `-L` rende raggiungibile dal PC la configurazione di Stremux, quindi la finestra va lasciata
   aperta fino all'ultimo passaggio:

   ```sh
   ssh -L 7010:127.0.0.1:7010 root@<indirizzo della TV>
   ```

   Al posto di `<indirizzo della TV>` scrivere l'indirizzo IP mostrato nelle impostazioni di rete della TV. La prima volta,
   rispondere `yes` alla domanda sull'autenticità. La password è `alpine`, se non è stata cambiata: mentre si scrive non compare
   nulla.

2. In quella finestra, installare Stremux:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/wildheathen/stremux-lg/main/install.sh | sh
   ```

   Alla fine compaiono l'indirizzo della pagina di stato e un **codice di accesso** ("Access code"), che serve solo per cambiare
   la configurazione in seguito da un telefono o da un altro PC.

3. Sul PC aprire <http://127.0.0.1:7010>, incollare l'indirizzo dell'add-on già in uso (finisce con `manifest.json`) e salvare.
   Se sono più di uno, scriverne uno per riga.

4. Nella stessa pagina premere **Aggiungi a Stremio**. Si apre Stremio Web: accedere con l'account usato sulla TV e confermare.
   Se il browser chiede di accedere ai dispositivi della rete locale, consentire.

5. Chiudere il terminale. Sulla TV aprire Stremio, andare negli add-on e sincronizzarli se Stremux non c'è ancora.

Da qui in poi scegliere le sorgenti con la scritta **Stremux**. Funzionano solo sulla TV: sugli altri dispositivi usare quelle
normali.

L'add-on originale resta installato, quindi ogni sorgente compare due volte. Si può togliere l'originale da Stremio, ma così
sparisce anche dagli altri dispositivi.

### Aggiornamento

Collegarsi alla TV come nel passaggio 1 e ripetere il comando del passaggio 2. La configurazione resta e, se c'è un film in
corso, non cambia nulla.

### Rimozione

Collegarsi alla TV come nel passaggio 1 ed eseguire:

```sh
curl -fsSL https://raw.githubusercontent.com/wildheathen/stremux-lg/main/install.sh | sh -s remove
```

Poi disinstallare l'add-on da Stremio.

## Pagina di stato

Aprire `http://<indirizzo della TV>:7010` da un telefono o da un PC di casa. Mostra a che punto è il film, la scorta e la velocità
degli ultimi 10 minuti e gli ultimi problemi. Se il film rallenta, dice se dipende dalla rete di casa, dalla linea o dalla
sorgente. È in italiano se il browser è in italiano, altrimenti in inglese.

## Come funziona

1. Stremux chiede le sorgenti agli add-on configurati e le ripropone con link che puntano alla TV stessa
   (`http://127.0.0.1:7010`).
2. Quando parte un film lo scarica a blocchi su 3 connessioni, fino a 32 MB per richiesta, lo decifra con OpenSSL e lo
   passa al lettore nell'ordine giusto.
3. Tiene pronta una scorta, in base alla memoria della TV: circa 100 MB con 1,6 GB di RAM, cioè 8 secondi a 90 Mbps, e
   tra 50 e 200 MB sulle altre TV. Inoltre riapre le connessioni che si fermano.

Se una sorgente si guasta:

- continua con l'indirizzo che funziona, anche se nel frattempo il link dell'add-on è scaduto;
- se non funziona più niente, richiede l'elenco agli add-on e continua con **lo stesso file** (stesso nome e stessa dimensione)
  da un altro link. Senza una copia identica il film si ferma;
- se la sorgente ha solo l'inizio del film, cerca quello intero allo stesso modo. Se non c'è riproduce quello che trova, e la
  sorgente va in fondo all'elenco, con la scritta "Incomplete file" (solo per i file MKV);
- le sorgenti dei server che hanno dato errori negli ultimi 15 minuti vanno in fondo, con la scritta "Unstable server".

## Sicurezza

- L'indirizzo dell'add-on può contenere la chiave del servizio debrid. Resta sulla TV, leggibile solo da Stremux, e non compare
  mai nella pagina o nel registro.
- L'add-on e i film rispondono solo alla TV stessa. Dalla rete di casa si apre la pagina di stato, senza password: mostra se c'è un
  film in corso e quanto è grande il file, mai il titolo. Per cambiare la configurazione serve il codice di accesso.
- Dopo l'avvio il programma lascia i privilegi di root.
- Quando un film rallenta prova a collegarsi al router e a `1.1.1.1`, per capire dove sta il problema. Non invia dati e non c'è
  telemetria.

## Problemi

- **L'add-on non si salva**: controllare che l'indirizzo si apra in un browser e finisca con `manifest.json`.
- **Stremio Web non riesce ad aggiungerlo**: la finestra del terminale del passaggio 1 deve essere aperta. Usare Chrome, Edge o
  Firefox.
- **Le sorgenti non compaiono sulla TV**: controllare che `http://<indirizzo della TV>:7010` si apra. Se non si apre, ripetere
  l'installazione.
- **Il film si ferma ancora**: guardare gli ultimi eventi nella pagina di stato mentre succede.
- Il registro è `/tmp/stremux.log` sulla TV. Non contiene titoli, link o chiavi, quindi si può allegare a una segnalazione. Nomina però i server che hanno risposto, da cui si capisce quali servizi si usano.

## Sviluppo

Nessuna dipendenza, e il codice deve restare compatibile con **Node 8**, quello delle TV del 2020. Le prove usano un add-on e un
server finti:

```sh
node test/test.js
node test/faults.js
node test/recovery.js
node test/requests.js
sudo env "PATH=$PATH" sh test/install.sh   # l'installazione, solo su Linux
```

Su GitHub partono da sole a ogni modifica di `main` e a ogni pull request.

Per provare le modifiche sulla TV: `./install.sh root@<indirizzo della TV>` copia i file di questa cartella.

## Note

Stremux non fornisce contenuti, sorgenti o account: scarica solo i link che gli add-on configurati danno già. Non è affiliato a
Stremio o LG. Il root e le modifiche alla TV sono a proprio rischio.

[Licenza MIT](LICENSE)
