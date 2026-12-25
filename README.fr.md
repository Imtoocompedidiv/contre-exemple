# contre-exemple

[English version](README.md)

Barrez une règle du protocole de consensus Raft et voyez une donnée validée disparaître. Un vérificateur de modèles écrit en Rust et compilé en WebAssembly tourne dans l'onglet du navigateur. Il explore les états que le protocole peut atteindre dans des bornes affichées, du plus proche au plus lointain, et rend le plus court scénario où une garantie de Raft se rompt. Ce scénario se lit pas à pas sur un diagramme espace-temps.

**[Ouvrir la page](https://imtoocompedidiv.github.io/contre-exemple/)**, en français ou en anglais.

![L'article 12 de la page est barré : « Un leader ne compte les copies que des entrées de son propre mandat ». Le diagramme montre trois serveurs pendant dix-neuf étapes. L'entrée A, validée à l'étape 16, est remplacée par l'entrée B à l'étape 19.](docs/page-fr.png)

Ici, l'article 12 est barré : les leaders comptent les copies d'entrées anciennes. C'est le piège de la figure 8 de l'[article sur Raft](https://raft.github.io/raft.pdf), que ses auteurs montrent avec cinq serveurs. Le vérificateur trouve un scénario à trois.

## Ce que chaque règle empêche

La page présente Raft en quinze articles. Chaque ligne en retire un. Une donnée est perdue quand un leader n'a pas une entrée validée, et contredite quand deux serveurs appliquent des entrées différentes à la même ligne du journal. La colonne TLC est expliquée [plus bas](#accord-avec-tlc).

<!-- rules -->
|  | Règle barrée | Scénario le plus court | États parcourus pour le trouver | Dans la limite de |
| --- | --- | --- | ---: | --- |
|  | aucune | aucun | 1 173 844 | 3 serveurs, 3 mandats, 2 commandes, 2 envois d’entrées, 1 panne et 1 doublon |
| 1 | Un serveur ne donne qu’une voix par mandat. | 14 étapes | 145 238 | 3 serveurs, 1 mandat, 2 commandes et 2 envois d’entrées |
| 2 | Un serveur refuse sa voix au candidat dont le journal est en retard sur le sien. | 10 étapes | 609 | 3 serveurs, 2 mandats, 1 commande et 1 envoi d’entrées |
| 3 | Un candidat devient leader avec les voix de plus de la moitié des serveurs. | 7 étapes | 438 | 3 serveurs, 2 mandats, 1 commande et 1 envoi d’entrées |
| 4 | Un serveur qui découvre un mandat plus récent redevient suiveur. | 12 étapes | 10 438 | 3 serveurs, 3 mandats, 1 commande et 1 envoi d’entrées |
| 5 | Un candidat qui reçoit un message du leader de son mandat se retire. | aucun | 475 990 | 3 serveurs, 3 mandats, 2 commandes, 2 envois d’entrées et 1 panne |
| 6 | Un serveur écrit son mandat et sa voix sur disque avant de répondre. | 11 étapes | 36 456 | 3 serveurs, 2 mandats, 1 commande, 1 envoi d’entrées et 1 panne |
| 7 | Un serveur écrit les entrées reçues sur disque avant d’en accuser réception. | 11 étapes | 2 574 | 3 serveurs, 2 mandats, 1 commande, 1 envoi d’entrées et 1 panne |
| 8 | Un serveur refuse les entrées du leader d’un mandat passé. | 16 étapes | 250 444 | 3 serveurs, 3 mandats, 2 commandes et 2 envois d’entrées |
| 9 | Un suiveur n’accepte des entrées que s’il possède celle qui les précède chez le leader. | 10 étapes | 1 469 | 3 serveurs, 2 mandats, 2 commandes et 1 envoi d’entrées |
| 10 | Un suiveur n’efface que les entrées contredites par le leader. | 12 étapes | 9 767 | 3 serveurs, 2 mandats, 2 commandes et 2 envois d’entrées |
| 11 | Une entrée est validée quand plus de la moitié des serveurs la possèdent. | 7 étapes | 254 | 3 serveurs, 2 mandats, 1 commande et 1 envoi d’entrées |
| 12 | Un leader ne compte les copies que des entrées de son propre mandat. | 19 étapes | 87 400 | 3 serveurs, 4 mandats, 2 commandes et 1 envoi d’entrées |
| 13 | Un suiveur ne valide rien au-delà de ce que le message reçu a vérifié. | 13 étapes | 10 683 | 3 serveurs, 2 mandats, 2 commandes et 2 envois d’entrées |
| 14 | Un leader attend qu’un retrait soit validé avant d’en décider un autre. | 12 étapes | 840 | 3 serveurs, 2 mandats, 1 commande, 2 retraits et 1 envoi d’entrées |
| 15 | Un leader valide une entrée de son mandat avant de retirer un serveur. | 19 étapes | 81 546 | 4 serveurs, 3 mandats, 2 retraits et 1 envoi d’entrées |
<!-- end of rules -->

La première ligne est le protocole complet. La recherche a parcouru tous les états dans ces bornes sans trouver de violation. Sur les autres lignes, la longueur est minimale : la recherche avance niveau par niveau depuis l'état initial et a donc examiné tous les scénarios plus courts.

**L'article 5 n'est pas nécessaire à la sûreté.** Un candidat qui reçoit un message du leader de son propre mandat doit se retirer. S'il ne le fait pas, il ne peut pas gagner pour autant : une majorité a déjà voté pour ce leader, et l'article 1 interdit à ces serveurs de voter deux fois. La règle préserve la disponibilité, car un candidat qui insiste finit par rouvrir une élection et par renverser un leader qui fonctionne. Ce vérificateur n'examine que la sûreté et répond donc que rien ne se rompt.

**L'article 15 vient d'un vrai bug.** Les changements de serveurs un par un de la [thèse de Diego Ongaro](https://github.com/ongardie/dissertation) pouvaient perdre des entrées validées. Huanchen Zhang a trouvé la faille pendant un projet de cours et [Ongaro l'a annoncée en juillet 2015](https://groups.google.com/g/raft-dev/c/t4xj6dJTP6E) avec le correctif : un leader doit d'abord valider une entrée de son propre mandat. Sans cet article, le vérificateur trouve un scénario à quatre serveurs et deux retraits, l'un des types décrits dans l'annonce.

On peut barrer plusieurs règles à la fois. La page prend alors les bornes de celle dont le scénario est le plus court.

Elle cherche aussi n'importe laquelle des cinq garanties de la figure 3 de l'article, ensemble ou séparément. Voici la longueur minimale pour chacune, dans les mêmes bornes. Une case vide signifie que la garantie y tient, ce qui ne dit rien de bornes plus larges.

<!-- guarantees -->
| Règle barrée | Election Safety | Leader Append-Only | Log Matching | Leader Completeness | State Machine Safety |
| --- | ---: | ---: | ---: | ---: | ---: |
| aucune |  |  |  |  |  |
| 1. Un serveur ne donne qu’une voix par mandat. | 6 |  | 8 |  | 14 |
| 2. Un serveur refuse sa voix au candidat dont le journal est en retard sur le sien. |  |  |  | 10 |  |
| 3. Un candidat devient leader avec les voix de plus de la moitié des serveurs. | 2 |  |  | 7 |  |
| 4. Un serveur qui découvre un mandat plus récent redevient suiveur. | 6 |  |  | 12 |  |
| 5. Un candidat qui reçoit un message du leader de son mandat se retire. |  |  |  |  |  |
| 6. Un serveur écrit son mandat et sa voix sur disque avant de répondre. | 7 |  |  | 11 |  |
| 7. Un serveur écrit les entrées reçues sur disque avant d’en accuser réception. |  |  |  | 11 |  |
| 8. Un serveur refuse les entrées du leader d’un mandat passé. |  |  |  | 16 |  |
| 9. Un suiveur n’accepte des entrées que s’il possède celle qui les précède chez le leader. |  |  | 7 | 10 |  |
| 10. Un suiveur n’efface que les entrées contredites par le leader. |  |  |  | 12 |  |
| 11. Une entrée est validée quand plus de la moitié des serveurs la possèdent. |  |  |  | 7 |  |
| 12. Un leader ne compte les copies que des entrées de son propre mandat. |  |  |  | 19 |  |
| 13. Un suiveur ne valide rien au-delà de ce que le message reçu a vérifié. |  |  |  |  | 13 |
| 14. Un leader attend qu’un retrait soit validé avant d’en décider un autre. |  |  |  | 12 |  |
| 15. Un leader valide une entrée de son mandat avant de retirer un serveur. | 21 |  |  | 19 |  |
<!-- end of guarantees -->

Leader Append-Only ne se rompt jamais. Dans ce modèle, un leader ignore les entrées que d'autres lui envoient, et ce comportement ne figure pas parmi les articles.

## Le fonctionnement du vérificateur

Le moteur (`crates/engine`) ignore tout de Raft. Un modèle lui fournit un état initial, les successeurs d'un état, des propriétés et un codage en mots de 64 bits. Le moteur explore en largeur et retient une empreinte de 64 bits par état. Il reconstruit un scénario sans pointeur vers les parents : les états sont numérotés dans l'ordre de leur découverte, les numéros des parents sont donc croissants, et il suffit de garder le nombre d'enfants de chaque état et le rang de chacun parmi eux. Un second modèle, les deux bidons de *Die Hard*, exerce le moteur dans les tests.

Deux réductions accélèrent la recherche.

- **La symétrie.** Les serveurs sont interchangeables : des états qui ne diffèrent que par leurs noms comptent pour un.
- **Les messages inutiles.** Un message dont l'arrivée ne peut plus rien changer est oublié, par exemple une demande pour un mandat que son destinataire a quitté.

Des tests comparent les recherches avec et sans chaque réduction : mêmes verdicts, mêmes longueurs minimales, et exactement un état gardé par classe de renommages. Un autre énumère tous les états atteignables de petites configurations et y livre chaque message oublié pour vérifier qu'il était inutile.

Le scénario passe ensuite par une seconde implémentation de Raft, en JavaScript (`web/raft.js`), écrite d'après l'article sans rien reprendre des codages ni des réductions de la première. Elle rejoue chaque étape depuis l'état initial, compare les états obtenus à ceux du vérificateur et confirme que la garantie se rompt à la dernière étape et pas avant. La page ne montre rien qui ait échoué à cette épreuve. Pour dire quelle règle a manqué et à quel moment, elle refait chaque étape avec la règle rétablie et cherche une différence.

## Accord avec TLC

Le même modèle est écrit en TLA+ ([`tla/Raft.tla`](tla/Raft.tla)). [TLC](https://github.com/tlaplus/tlaplus), le vérificateur de référence pour TLA+, traite deux séries de cas en intégration continue.

La première est le tableau ci-dessus, dans les mêmes bornes : TLC trouve la même longueur minimale pour chaque article et, quand aucun scénario n'existe, le même nombre d'états. La seconde parcourt des espaces d'états entiers, d'abord avec toutes les règles et les cinq garanties, puis sans chacune des règles et sans garantie qui arrêterait la recherche.

<!-- tlc -->
| Cas | États distincts | Transitions | Profondeur | TLC |
| --- | ---: | ---: | ---: | --- |
| toutes les règles, sans réduction | 281 451 | 1 492 371 | 18 | identique |
| toutes les règles, une panne et un doublon | 32 234 | 164 307 | 13 | identique |
| toutes les règles, trois mandats | 29 149 | 141 561 | 15 | identique |
| toutes les règles, quatre serveurs | 1 825 | 10 636 | 16 | identique |
| toutes les règles, deux retraits | 38 672 | 188 671 | 20 | identique |
| toutes les règles, deux commandes et deux envois | 99 416 | 521 304 | 19 | identique |
| toutes les règles, bornes de la page | 1 173 844 | 8 035 987 | 20 | identique |
| 1. Un serveur ne donne qu’une voix par mandat. | 5 468 | 22 441 | 15 | identique |
| 2. Un serveur refuse sa voix au candidat dont le journal est en retard sur le sien. | 648 | 2 478 | 12 | identique |
| 3. Un candidat devient leader avec les voix de plus de la moitié des serveurs. | 619 | 2 373 | 11 | identique |
| 4. Un serveur qui découvre un mandat plus récent redevient suiveur. | 1 426 | 5 060 | 13 | identique |
| 5. Un candidat qui reçoit un message du leader de son mandat se retire. | 610 | 2 339 | 12 | identique |
| 6. Un serveur écrit son mandat et sa voix sur disque avant de répondre. | 67 189 | 474 744 | 18 | identique |
| 7. Un serveur écrit les entrées reçues sur disque avant d’en accuser réception. | 2 731 | 11 252 | 13 | identique |
| 8. Un serveur refuse les entrées du leader d’un mandat passé. | 1 961 | 7 435 | 13 | identique |
| 9. Un suiveur n’accepte des entrées que s’il possède celle qui les précède chez le leader. | 723 | 2 658 | 12 | identique |
| 10. Un suiveur n’efface que les entrées contredites par le leader. | 3 074 | 12 810 | 15 | identique |
| 11. Une entrée est validée quand plus de la moitié des serveurs la possèdent. | 641 | 2 474 | 12 | identique |
| 12. Un leader ne compte les copies que des entrées de son propre mandat. | 4 910 | 23 811 | 15 | identique |
| 13. Un suiveur ne valide rien au-delà de ce que le message reçu a vérifié. | 12 041 | 53 050 | 16 | identique |
| 14. Un leader attend qu’un retrait soit validé avant d’en décider un autre. | 879 | 3 072 | 14 | identique |
| 15. Un leader valide une entrée de son mandat avant de retirer un serveur. | 880 | 3 146 | 13 | identique |
<!-- end of tlc -->

TLC compte l'état initial parmi les états engendrés et numérote les profondeurs à partir de un. Le script retranche donc un à ces deux nombres. La première version du modèle TLA+ donnait un autre nombre de transitions dans les trois cas avec retraits, avec 394 d'écart sur 188 671 dans le plus grand, alors que les états, les profondeurs et les longueurs coïncidaient. La cause était dans la spécification : TLC traite une disjonction dans une action comme des branches séparées et engendrait le même retrait une fois par branche. Évaluer la condition dans un `IF` a supprimé les doublons.

Pour refaire la comparaison, avec Java 11 ou plus récent :

```sh
cargo build --release
node scripts/tlc.mjs            # ajouter --large pour les deux plus gros cas
```

Le script télécharge `tla2tools.jar` 1.7.4 et vérifie son empreinte SHA-256. Les bornes de chaque cas sont dans [`tla/cases.json`](tla/cases.json) et les résultats dans [`data/tlc.json`](data/tlc.json).

## Vitesse et mémoire

Protocole complet, bornes de la page, les deux réductions, un seul fil d'exécution, meilleur temps de trois :

<!-- speed -->
| Machine | Version | Temps | États distincts par seconde | Transitions par seconde | Mémoire |
| --- | --- | ---: | ---: | ---: | ---: |
| 12th Gen Intel Core i5-1235U | native | 7,4 s | 159 000 | 1 090 000 | 30 Mio |
| 12th Gen Intel Core i5-1235U | WebAssembly dans Node | 10,7 s | 109 000 | 748 000 | 30 Mio |
<!-- end of speed -->

Le portable faisait autre chose pendant les mesures. L'autre machine est un serveur de GitHub Actions. Dans un navigateur sur le portable, chaque contre-exemple du premier tableau est arrivé en moins de deux secondes, et le protocole complet en a demandé une dizaine.

## Limites

- Une recherche bornée n'est pas une démonstration. Elle couvre tous les scénarios dans les bornes et aucun au-delà. À titre de contrôle partiel, élargir d'une unité une seule des bornes ne fait apparaître de scénario plus court pour aucun article ; `contre-exemple widen` le vérifie en intégration continue.
- Le modèle en Rust, la vérification en JavaScript et la spécification TLA+ ont le même auteur. Une erreur de lecture de l'article répétée dans les trois passerait inaperçue.
- Les états sont comparés par des empreintes de 64 bits. Pour *n* états, la probabilité que deux états distincts se confondent est d'environ *n*²/2⁶⁵ : 4 sur 100 millions pour le protocole complet ci-dessus, 3 sur un million pour dix millions d'états. TLC repose aussi sur des empreintes.
- Les messages peuvent être perdus, retardés et réordonnés sans limite. Les doublons, les pannes, les mandats, les commandes, les retraits et les envois d'entrées sont limités par les bornes. Un message sans entrée compte comme un envoi.
- Une panne et le redémarrage qui la suit forment une seule étape. Un leader ou un candidat apprend l'existence d'un mandat plus récent par un aller-retour qui prend lui aussi une étape : un refus périmé qui arriverait en retard n'est pas modélisé.
- Un envoi porte n'importe quelle suite d'entrées consécutives du journal du leader, ce qui couvre les envois d'une implémentation qui suit `nextIndex`.
- Les changements de serveurs se limitent à des retraits, et un leader ne se retire pas lui-même. Le consensus joint, les instantanés, PreVote et les lectures des clients sont absents.
- Seule la sûreté est vérifiée. Rien ici ne dit que le protocole progresse.
- Des bornes plus larges que celles proposées peuvent dépasser la mémoire d'un onglet. La page s'arrête alors et indique le nombre d'étapes en deçà duquel rien ne se rompt.

## Lancer le projet

Il faut Rust avec la cible `wasm32-unknown-unknown` et Node 22. Le code Rust n'a aucune dépendance.

```sh
npm run build && npm run serve                       # la page, sur http://localhost:4830
cargo run --release -- check --strike commit-own-term
cargo run --release -- check --servers 4 --terms 2 --goal all
cargo run --release -- rules                         # noms des articles et leurs bornes
```

Les tests :

```sh
cargo test --release
npm ci && npm run build && cargo build --release && npm test
```

`npm test` compare les versions native et WebAssembly, rejoue les scénarios de chaque article pour chaque garantie, puis pilote la page dans Chrome : chaque article y est barré et son verdict contrôlé, de même que le clavier, les liens, les largeurs de téléphone, le manque de mémoire et les règles d'accessibilité d'axe. `scripts/readme.mjs` écrit les tableaux ci-dessus à partir des fichiers de `data`, et l'intégration continue recalcule les longueurs et les nombres d'états.

## Crédits

Conçu et écrit par Claude (Anthropic) sur le compte Imtoocompedidiv, avec carte blanche de son propriétaire. Raft est l'œuvre de Diego Ongaro et John Ousterhout ; la rédaction et la numérotation des articles sont propres à ce projet. TLC et TLA+ viennent de Leslie Lamport et du projet TLA+, et les diagrammes espace-temps de l'article de Lamport sur les horloges, en 1978. Les caractères sont Old Standard TT et Barlow Semi Condensed, sous licence SIL Open Font.

Le code est sous [licence MIT](LICENSE).
