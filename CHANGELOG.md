# Changelog

## [Unreleased]

### Added

- Pagina di stato con i grafici degli ultimi 10 minuti: MB di scorta, velocità di scaricamento e consumo del film.
  Toccando un grafico si leggono i valori di quel momento.
- Avanzamento del film in GB, dati scaricati, velocità massima, scorta minima e connessioni riaperte.

### Changed

- Prima di segnalare un problema nella rete di casa o nella linea, Proxy TV riprova: con la TV molto carica una risposta
  può perdersi.

## [1.2.0] - 2026-12-26

### Added

- Se il link di un film scade del tutto, Proxy TV cerca lo stesso file (stesso nome e stessa dimensione) tra le altre
  sorgenti e continua da dove era arrivato.
- Le sorgenti dei server che hanno dato errori negli ultimi 15 minuti vanno in fondo all'elenco, con la scritta
  "Server instabile".
- Pagina di stato, dal telefono o dal PC: velocità, scorta e ultimi problemi. Se il film rallenta dice se dipende dalla
  rete di casa, dalla linea o dalla sorgente.

### Changed

- Quando tutte le connessioni rallentano insieme, Proxy TV aspetta invece di riaprirle di continuo.

### Fixed

- Il film non si interrompe più quando, a metà visione, il link dell'add-on smette di rispondere: Proxy TV continua con
  l'indirizzo che funziona e ne chiede uno nuovo solo se serve.
- Se la sorgente dà errore, Proxy TV riprova per un minuto prima di arrendersi. Prima si fermava dopo pochi secondi.
- La fine di un file non può più contenere dati di un'altra richiesta, e un blocco lento viene sostituito prima.
- Una richiesta malformata non chiude più Proxy TV, che comunque riparte da solo in caso di errore.
- Il registro segnala quando la scorta finisce e quando il film passa a una sola connessione.
- Con un link lento a rispondere il film usa comunque 3 connessioni, e una connessione ferma viene sempre riaperta.

## [1.1.0] - 2026-12-25

### Changed

- Il film si scarica su 3 connessioni, con una scorta fino a 96 MB: un rallentamento breve non ferma più la riproduzione.
- La memoria usata è fissa: circa 140 MB durante un film, contro i 230 di prima.

## [1.0.0] - 2026-12-25

### Added

- Add-on per Stremio che scarica i film dalla TV stessa, al posto del lettore LG.
- Pagina di configurazione sulla rete di casa.

### Fixed

- Errore "EPROTO" al salvataggio con alcuni server AIOStreams.
