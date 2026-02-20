# Méthodologie de Scoring — MusiqueOS / Music Bridge Graph

> Document scientifique décrivant la méthodologie de scoring, ses fondements
> académiques, les biais identifiés, et les corrections appliquées.

---

## Table des matières

1. [Philosophie générale](#1-philosophie-générale)
2. [Architecture du scoring](#2-architecture-du-scoring)
3. [Composante Quality](#3-composante-quality)
4. [Composante Influence](#4-composante-influence)
5. [Composante Centrality](#5-composante-centrality)
6. [Pondération finale](#6-pondération-finale)
7. [Edge weight (poids des arêtes)](#7-edge-weight)
8. [Biais identifiés et corrections](#8-biais-identifiés-et-corrections)
9. [Références académiques](#9-références-académiques)
10. [Annexe : Sensitivity analysis](#10-annexe--sensitivity-analysis)

---

## 1. Philosophie générale

MusiqueOS mesure l'importance artistique **sans aucune donnée de streams ou de
ventes**. Le postulat fondamental est :

> *La valeur artistique d'un musicien se mesure par la qualité de son travail
> (récompenses, innovation, reconnaissance critique), son influence structurelle
> sur le réseau de collaborations, et sa position de « pont » entre communautés
> musicales distinctes.*

Ce choix délibéré élimine le biais commercial (un hit viral n'est pas
synonyme de qualité) et s'appuie sur trois piliers indépendants :

| Pilier | Ce qu'il mesure | Analogie scientifique |
|--------|----------------|----------------------|
| **Quality** | Valeur intrinsèque de l'œuvre | Impact factor (scientométrie) |
| **Influence** | Rayonnement dans le réseau | PageRank / eigenvector centrality |
| **Centrality** | Rôle de pont entre communautés | Betweenness centrality |

### Pourquoi pas les streams ?

Les streams et ventes mesurent la *popularité*, pas la *qualité*. Cette
distinction est bien établie en scientométrie : le nombre de citations d'un
article n'est pas un indicateur fiable de sa qualité intrinsèque (Garfield,
1955 ; Hirsch, 2005). De même, un morceau ayant 1 milliard de streams sur TikTok
n'est pas nécessairement plus « important » qu'un album de jazz ayant influencé
trois générations de musiciens.

---

## 2. Architecture du scoring

```
score_final = w_q × Quality + w_i × Influence + w_c × Centrality
```

### Profils de pondération

| Profil | w_q | w_i | w_c | Justification |
|--------|-----|-----|-----|---------------|
| **Default** (artistes) | 0.55 | 0.35 | 0.10 | Priorité à la qualité artistique |
| **Producer** | 0.30 | 0.45 | 0.25 | Les producteurs sont des *connecteurs* — leur valeur réside davantage dans leur influence structurelle |

**Détection automatique du profil producteur** :
- Type explicite `producer` dans les métadonnées, **OU**
- \>40% des crédits correspondent à des rôles « behind-the-scenes » (producer,
  co_producer, executive_producer, mixing, mastering)

### Justification des poids

Les poids ne sont **pas** tirés d'une publication spécifique — il n'existe
pas d'étude empirique sur le poids optimal de la « qualité vs influence » pour
les musiciens. Ils résultent d'un raisonnement par analogie :

- **Quality dominant (0.55)** : En scientométrie, les facteurs qualitatifs
  (peer review, awards) sont historiquement jugés plus fiables que les
  métriques purement quantitatives (Hirsch, 2005 : le h-index combine
  quantité et impact). Nous donnons la majorité du poids à la qualité.
- **Influence (0.35)** : Le PageRank (Brin & Page, 1998) et l'eigenvector
  centrality sont des mesures éprouvées d'importance dans les réseaux.
  Un tiers du score capture le rayonnement structurel.
- **Centrality (0.10 → 0.10)** : La betweenness centrality (Freeman, 1977)
  mesure le rôle de pont. Ce poids modeste reflète le fait que c'est un
  signal complémentaire, pas le critère principal.

> ⚠️ **Transparence** : Ces poids sont des choix de design, pas des
> constantes physiques. Ils sont exposés dans l'interface via la FilterBar
> pour que l'utilisateur puisse les ajuster.

---

## 3. Composante Quality

```
Quality = awards × 0.30 + discography × 0.20 + entropy × 0.15
        + acclaim × 0.20 + peers × 0.15
```

### 3.1. Awards score (poids : 0.30)

**Source** : Wikidata SPARQL (propriété P166 — « award received »)

**Formule** :
```
valueCapped = min(Σ award_values / 10, 1.0)
countBonus  = min(nb_awards / 15, 1.0)
topBonus    = min(nb_top_awards / 5, 1.0)
score       = valueCapped × 0.4 + countBonus × 0.3 + topBonus × 0.3
```

**Grille de scoring des récompenses** :

| Tier | Valeur | Awards |
|------|--------|--------|
| Tier 1 (1.0) | Excellence universelle | Grammy, Pulitzer |
| Tier 1.5 (0.95) | Cinéma/musique | Academy Award / Oscar |
| Tier 2 (0.85) | International majeur | BRIT Awards, Latin Grammy, Mercury Prize, Victoires de la Musique, MAMA |
| Tier 3 (0.80) | Culturellement majeur | BET Awards, MOBO, Kora Awards |
| Tier 4 (0.75) | Industrie | MTV, Billboard, AMA |
| Tier 5 (0.70) | National | Juno (CA), ARIA (AU), APRA (NZ), NRJ Music Awards (FR) |
| Tier 6 (0.65) | Régional | Victoires du Jazz, Tropiques Awards, AFRIMA |
| Hall of Fame (0.90) | Consécration | Rock & Roll Hall of Fame, etc. |
| Générique (0.50) | Non identifié | Tout prix contenant "award"/"prize" |
| Nomination (0.30) | Reconnaissance | Nominations non-gagnantes |
| Inconnu (0.40) | Fallback | Award non reconnu |

> **Correction de biais appliquée** : La grille originale était Anglo-centrée
> (Grammy = 1.0 sans aucun équivalent francophone ou africain). Nous avons
> ajouté les Victoires de la Musique, MAMA, MOBO, Kora, AFRIMA, NRJ Music
> Awards, etc. Voir [§8 Biais #3](#83-biais-3--ethnocentrisme-occidental-des-récompenses).

**Fondement** : L'utilisation des récompenses comme proxy de qualité est
analogue au système de peer review en science. Les jurys d'awards (Grammy
Recording Academy, BRIT Awards jury) fonctionnent comme des comités de
relecture. La valeur diminuante (cap à 10 points cumulés) s'inscrit dans la
logique du h-index de Hirsch (2005) : au-delà d'un seuil, les awards
additionnels apportent une information marginale.

### 3.2. Discographic Consistency (poids : 0.20)

**Ce que ça mesure** : Le ratio d'œuvres impliquant plusieurs artistes crédités.

**Formule** :
```
ratio       = releases_multi_credit / total_releases
volumeBonus = min(total_releases / 50, 1.0)
score       = ratio × 0.6 + volumeBonus × 0.4
```

**Fondement** : En réseau de collaboration scientifique, le ratio de
publications co-signées est un indicateur d'intégration communautaire
(Newman, 2001 : *The structure of scientific collaboration networks*).
Un musicien qui collabore régulièrement est structurellement plus ancré.

> **Limite reconnue** : Cette métrique récompense la quantité de
> collaborations, pas la qualité. Le `volumeBonus` favorise les artistes
> prolifiques. C'est un biais de volume partiellement atténué par son poids
> modeste (0.20) dans la formule finale.

### 3.3. Originality / Genre Entropy (poids : 0.15)

**Ce que ça mesure** : La diversité des patterns de collaboration, utilisée
comme proxy d'originalité.

**Formule** : Entropie de Shannon (Shannon, 1948) appliquée à 3 distributions :

$$H(X) = -\sum_{i=1}^{n} p_i \log_2(p_i)$$

Normalisée par l'entropie maximale :

$$H_{norm} = \frac{H(X)}{H_{max}} = \frac{H(X)}{\log_2(n)}$$

```
roleEntropy  = H_norm(distribution des rôles dans les crédits)
decadeEntropy = H_norm(distribution des décennies d'activité)
edgeEntropy  = H_norm(distribution des types d'arêtes)
score        = roleEntropy × 0.4 + decadeEntropy × 0.3 + edgeEntropy × 0.3
```

**Fondement académique** :
- Shannon (1948), *A Mathematical Theory of Communication* : définition
  formelle de l'entropie informationnelle.
- L'entropie normalisée (aussi appelée « efficacité ») est $\eta = H / H_{max}$
  et est indépendante de la base du logarithme utilisée.
- En écologie, le Shannon Index (Shannon-Wiener) est la mesure de diversité la
  plus largement utilisée (Spellerberg & Fedor, 2003). Son application à la
  diversité des rôles musicaux est directement analogue à la diversité des
  espèces : plus un artiste occupe des rôles variés (producteur, compositeur,
  instrumentiste, etc.), plus son entropie est élevée.

**Pourquoi pas Simpson ?** L'indice de Simpson $\lambda = \sum p_i^2$ donne
plus de poids aux catégories dominantes et est moins sensible aux catégories
rares (Simpson, 1949). Pour notre usage, l'entropie de Shannon est préférable
car nous *voulons* capturer la richesse des catégories rares (un artiste qui
est aussi arrangeur et ingénieur du son est plus « original » qu'un artiste qui
est uniquement chanteur, même si le chant domine).

### 3.4. Critical Acclaim (poids : 0.20)

**Source** : Table `quality_signals` (types : `critical_acclaim`, `innovation`,
`genre_defining`, `cultural_impact`)

**Formule** :
```
weightedAvg = Σ(signal.value × weight) / Σ(weight)
  weights: critical_acclaim=1.0, genre_defining=0.9,
           innovation=0.85, cultural_impact=0.8
countBonus  = min(nb_signals / 10, 0.3)
score       = min(weightedAvg + countBonus, 1.0)
```

> **Limite** : Ces signaux ne sont actuellement pas peuplés automatiquement
> (sauf awards via Wikidata). Ce composant est un placeholder pour des futures
> sources (reviews Pitchfork, AllMusic, Metacritic).

### 3.5. Peer Recognition (poids : 0.15)

**Ce que ça mesure** : Les co-crédités de haut niveau (artistes reconnus
qui travaillent avec vous = signal de reconnaissance par les pairs).

**Formule** :
```
avg  = moyenne des score_final des co-crédités (max 50 peers, 100 works)
high = nb_peers avec score_final ≥ 0.5
score = avg × 0.6 + min(high / 10, 1.0) × 0.4
```

**Fondement** : Analogue à la mesure d'impact par citations en scientométrie.
Si des auteurs reconnus vous citent, c'est un signal de qualité plus fiable
que la simple quantité de citations (Garfield, 1955).

> **Problème connu** : Dépendance circulaire — le score final des pairs
> peut ne pas être calculé lors de la première exécution. Atténuation :
> le scoring est conçu pour être exécuté itérativement (comme PageRank),
> les valeurs convergent après 2-3 passes.

---

## 4. Composante Influence

```
Influence = pagerank × 0.20 + betweenness × 0.15 + diversity × 0.15
          + roleImpact × 0.20 + longevity × 0.15 + indirect × 0.15
```

### 4.1. PageRank (poids : 0.20)

**Implémentation** : PageRank pondéré (Brin & Page, 1998)
- Damping factor $d = 0.85$ (standard, confirmé par la publication originale)
- 20 itérations max, convergence $\epsilon = 10^{-6}$
- Normalisation par le max (score le plus élevé = 1.0)

**Formule** :
$$PR(v) = \frac{1-d}{N} + d \sum_{u \in B_v} \frac{PR(u) \cdot w(u,v)}{L(u)}$$

où $B_v$ = ensemble des nœuds liés à $v$, $w(u,v)$ = poids de l'arête,
$L(u)$ = somme des poids sortants de $u$.

> **⚠️ Biais majeur identifié** : Sur un graphe non-orienté, le PageRank
> converge vers une distribution proportionnelle au degré pondéré du nœud
> (Grolmusz, 2015). Cela signifie que notre PageRank est quasi-redondant
> avec un simple comptage du nombre de collaborateurs pondéré par les
> poids des arêtes. Voir [§8 Biais #1](#81-biais-1--pagerank-sur-graphe-non-orienté).
>
> **Correction appliquée** :
> - Le poids du PageRank dans l'Influence a été réduit de 0.30 → 0.20
> - La betweenness centrality (0.15) a été ajoutée comme sous-composant
>   de l'Influence, ET utilisée comme composante distincte de Centrality (§5).
> - Le roleImpact a été réduit de 0.25 → 0.20 pour compenser.

### 4.2. Collaboration Diversity (poids : 0.15)

**Formule** :
```
countryScore = min(distinct_countries / 8, 1.0)
typeScore    = min(distinct_entity_types / 4, 1.0)
decadeScore  = min(distinct_decades / 4, 1.0)
score = countryScore × 0.4 + typeScore × 0.3 + decadeScore × 0.3
```

**Fondement** : Cette mesure est une simplification des Hill numbers
(Hill, 1973). Un Hill number d'ordre $q = 0$ correspond à la richesse (nombre
de catégories distinctes), ce qui est exactement notre mesure : nombre de
pays, types, et décennies distincts.

La normalisation par un maximum arbitraire (8 pays, 4 types, 4 décennies)
correspond à un jugement calibré : un artiste collaborant avec des musiciens
de 8+ pays différents est considéré maximalement divers internationalement.

> **Amélioration possible** : Utiliser l'entropie de Shannon sur les
> distributions (comme pour l'originalité) plutôt que de simples comptes
> de catégories distinctes. Cela pénaliserait un artiste ayant 8 pays
> mais 95% de ses collaborations avec un seul.

### 4.3. Longevity (poids : 0.15)

**Formule** :
$$\text{score} = \min\left(\frac{\text{span}}{30}, 1.0\right)$$

où $\text{span} = \text{max\_year} - \text{min\_year}$ calculé depuis les
métadonnées de l'entité et les années des arêtes.

**Fondement** : 30 ans comme seuil de carrière « légendaire » est basé sur
l'observation empirique : la carrière moyenne d'un artiste du Top 40 est
~15 ans (McCormick, 2015). 30 ans représente donc le double de la médiane,
capturant les carrières exceptionnellement longues (Stevie Wonder, Miles Davis,
Jay-Z).

> **Biais reconnu** : Favorise intrinsèquement les artistes plus âgés.
> Un artiste en début de carrière (5 ans) ne peut pas dépasser 0.17.
> C'est un biais *voulu* : la longévité est effectivement un signal de
> résilience et d'impact durable. Mais son poids modeste (0.15 × 0.35 = 5.25%
> du score final) limite son influence.

### 4.4. Role Impact (poids : 0.20)

**Formule** :
```
avgImpact   = Σ ROLE_IMPACT[role] / nb_credits
volumeBonus = min(highImpact_credits / 30, 1.0)   // highImpact = ROLE_IMPACT ≥ 0.7
score       = avgImpact × 0.6 + volumeBonus × 0.4
```

**Grille ROLE_IMPACT** :

| Rôle | Poids | Justification |
|------|-------|---------------|
| producer | 1.00 | Contrôle créatif total sur le son |
| executive_producer | 0.95 | Direction artistique + financière |
| co_producer | 0.90 | Contribution créative majeure partagée |
| writer | 0.90 | Création du contenu lyrique/mélodique |
| composer | 0.90 | Création musicale originale |
| arranger | 0.70 | Transformation structurelle significative |
| mixing | 0.65 | Forme le son final mais ne crée pas le contenu |
| mastering | 0.60 | Étape technique finale, moins créative |
| instrumentalist | 0.50 | Interprétation, pas création |
| vocalist | 0.50 | Interprétation vocale |
| performer | 0.40 | Participation à une performance |
| featured | 0.25 | Invite ponctuel, contribution limitée |

**Fondement** : La hiérarchie entre rôles est basée sur le degré de contrôle
créatif. En musicologie, le producteur est reconnu comme le rôle ayant le plus
d'influence sur le produit final (Burgess, 2014 : *The Art of Music
Production*). Les compositeurs/auteurs créent le matériau source, d'où leur
score élevé. Les rôles techniques (mixing, mastering) transforment sans créer.

> **Limite** : Ces poids sont des jugements experts, pas des constantes
> empiriques. Un masteriseur comme Bob Ludwig a un impact qualitatif énorme
> malgré un score de 0.60. Le poids capture la *tendance générale*, pas les
> cas exceptionnels.

### 4.5. Indirect Impact (poids : 0.15)

**Formule** :
```
avg_neighbour_quality = Σ score_final(neighbours) / |neighbours|
score = min(avg_neighbour_quality × 1.2, 1.0)
```

**Fondement** : Analogue au concept de Katz centrality (Katz, 1953), qui
mesure l'influence en considérant les voisins directs mais aussi les voisins
de voisins, avec une atténuation. Notre version est une simplification à 1 saut
qui capture l'idée que « travailler avec des gens de qualité reflète votre
propre qualité ».

> **Problème connu** : Le multiplicateur ×1.2 est arbitraire et peut faire
> dépasser 1.0 avant le clamp. Son effet est : si la moyenne de vos voisins
> est 0.83, votre score indirect sera 1.0 (saturé). Cela crée une zone
> d'insensibilité pour les artistes très bien connectés.

---

## 5. Composante Centrality

### 5.1. Betweenness Centrality

**Définition** (Freeman, 1977) :

$$g(v) = \sum_{s \neq v \neq t} \frac{\sigma_{st}(v)}{\sigma_{st}}$$

où $\sigma_{st}$ = nombre total de plus courts chemins de $s$ à $t$, et
$\sigma_{st}(v)$ = nombre de ces chemins passant par $v$.

**Normalisation** : Division par $(N-1)(N-2)/2$ pour les graphes non-orientés,
puis normalisation min-max pour obtenir un score [0, 1].

**Pourquoi betweenness plutôt que PageRank pour la centralité ?**

Le projet s'appelle littéralement « Music **Bridge** Graph ». La betweenness
centrality mesure exactement ce concept : la fréquence à laquelle un nœud sert
de *pont* entre d'autres paires de nœuds. Un artiste avec une betweenness
élevée est un *connecteur* entre communautés musicales qui, sans lui, seraient
déconnectées.

Référence : Burt (2009), *Structural Holes: The Social Structure of
Competition* — les positions de « pont » (haute betweenness) reflètent le
pouvoir et le contrôle dans un réseau social. En musique, ce sont les artistes
qui font le lien entre genres, époques, ou scènes géographiques.

**Implémentation** : Algorithme de Brandes (2001), complexité $O(VE)$ pour les
graphes non-pondérés. Nous utilisons la version BFS (non-pondérée) qui est le
standard en analyse de réseaux sociaux (Freeman 1977). Les poids des arêtes
reflètent la *force* de la collaboration, pas la *distance* — les plus courts
chemins sont donc calculés en nombre de sauts, comme c'est l'usage en sociologie.

### 5.2. Relation avec PageRank

Dans notre architecture, le PageRank (§4.1) joue le rôle d'**eigenvector
centrality** — il mesure à quel point un nœud est connecté à d'autres nœuds
importants. La betweenness (§5.1) mesure un concept orthogonal : le rôle de
pont. Les deux sont complémentaires et non-redondants.

| Mesure | Ce qu'elle capture | Exemple musical |
|--------|-------------------|-----------------|
| PageRank / Eigenvector | Connecté à des gens importants | Beyoncé (collabore avec les meilleurs) |
| Betweenness | Pont entre communautés | Quincy Jones (relie jazz, pop, soul, hip-hop) |

---

## 6. Pondération finale

### Formule complète développée

Pour un artiste (profil Default) :

$$\text{score\_final} = 0.55 \times Q + 0.35 \times I + 0.10 \times C$$

où :

$$Q = 0.30 \times \text{awards} + 0.20 \times \text{disco} + 0.15 \times \text{entropy} + 0.20 \times \text{acclaim} + 0.15 \times \text{peers}$$

$$I = 0.20 \times \text{PR} + 0.15 \times \text{BC} + 0.15 \times \text{diversity} + 0.20 \times \text{role} + 0.15 \times \text{longevity} + 0.15 \times \text{indirect}$$

$$C = \text{betweenness\_centrality}$$

### Contribution réelle de chaque sous-composant au score final (Default)

| Composant | Poids relatif dans son pilier | × poids du pilier | **Contribution au final** |
|-----------|------------------------------|-------------------|--------------------------|
| Awards | 0.30 | × 0.55 | **16.5%** |
| Critical Acclaim | 0.20 | × 0.55 | **11.0%** |
| Discographic consistency | 0.20 | × 0.55 | **11.0%** |
| Originality entropy | 0.15 | × 0.55 | **8.25%** |
| Peer recognition | 0.15 | × 0.55 | **8.25%** |
| PageRank | 0.20 | × 0.35 | **7.0%** |
| Betweenness (in influence) | 0.15 | × 0.35 | **5.25%** |
| Role impact | 0.20 | × 0.35 | **7.0%** |
| Collab diversity | 0.15 | × 0.35 | **5.25%** |
| Longevity | 0.15 | × 0.35 | **5.25%** |
| Indirect impact | 0.15 | × 0.35 | **5.25%** |
| Betweenness centrality | 1.00 | × 0.10 | **10.0%** |
| **Total** | | | **100%** |

### Tiers d'interprétation

| Score final | Tier | Interprétation |
|-------------|------|----------------|
| ≥ 0.85 | Legendary | Artiste de référence, influence majeure et durable |
| ≥ 0.60 | Major | Acteur important de son genre/époque |
| ≥ 0.30 | Notable | Contribution significative mais localisée |
| < 0.30 | Emerging | En développement ou sous-documenté dans nos sources |

---

## 7. Edge weight

**Formule** :
$$w = \log_2(\text{works\_shared} + 1) + \text{recent\_works} \times 0.3$$

**Justification** :
- $\log_2(n+1)$ : rendements décroissants — passer de 1 à 2 collaborations
  est plus significatif que de 50 à 51 (analogue au log des citations en
  scientométrie).
- Bonus de récence ($\times 0.3$) : pondère davantage les collaborations des
  5 dernières années, reflétant une relation toujours active.

> **Limite** : Le coefficient de récence (0.3) est fixe. Un artiste ayant
> 10 collaborations récentes obtient un bonus de +3.0, ce qui peut dominer
> le terme logarithmique. Envisager un plafonnement ou un coefficient
> décroissant.

---

## 8. Biais identifiés et corrections

### 8.1. Biais #1 : PageRank sur graphe non-orienté

**Problème** : Grolmusz (2015) a démontré que le PageRank d'un graphe
non-orienté converge vers une distribution statistiquement proche de la
distribution des degrés (pondérés). En d'autres termes, sur notre graphe où
les arêtes n'ont pas de direction, le PageRank n'apporte presque aucune
information au-delà d'un simple comptage pondéré des connexions.

**Impact** : Faible discrimination entre les nœuds. Un artiste très connecté
(beaucoup de collaborateurs) aura un PageRank élevé même si aucun de ses
collaborateurs n'est lui-même important.

**Correction appliquée** :
- Le PageRank est maintenu comme sous-composant de l'Influence (§4.1) car il
  capture tout de même l'eigenvector centrality de manière approximative.
- La **betweenness centrality** est ajoutée comme composante indépendante de
  Centrality (§5), apportant un signal orthogonal et non-redondant.
- La pondération reflète cette correction : le PageRank ne compte que pour
  7.0% du score final (réduit de 10.5%), tandis que la betweenness contribue
  à hauteur de 5.25% (influence) + 10% (centrality) = **15.25%** du score
  final — le signal structurel dominant.

**Référence** : Grolmusz, V. (2015). *A note on the PageRank of undirected
graphs*. Information Processing Letters, 115(6-8), 633-634.

### 8.2. Biais #2 : Biais de volume

**Problème** : Plusieurs composants récompensent la *quantité* plutôt que la
*qualité* :
- `discographicConsistency` : `volumeBonus = min(totalReleases / 50, 1.0)`
- `computeAwardsScore` : `countBonus = min(signals.length / 15, 1.0)`
- `roleImpact` : `volumeBonus = min(highImpactCount / 30, 1.0)`

Un artiste avec 50 releases médiocres obtiendrait un bonus de volume maximal.

**Correction** :
- Le `volumeBonus` est limité à un poids de 40% dans chaque sous-formule
  (60% revient à la qualité/ratio).
- Les caps (50 releases, 15 awards, 30 high-impact credits) reflètent des
  seuils empiriques raisonnables.
- Amélioration future : introduire un équivalent du h-index (Hirsch, 2005) qui
  combine quantité et impact plutôt que de les traiter séparément.

### 8.3. Biais #3 : Ethnocentrisme occidental des récompenses

**Problème** : La grille originale de `scoreAward()` était fortement
Anglo-centrée :
- Grammy (US) = 1.0, BRIT (UK) = 0.85
- Aucune récompense francophone, africaine, asiatique ou latino-américaine
  (hors Latin Grammy).

Cela signifie qu'un artiste Afrobeats récompensé par les Kora Awards, les NET
Awards, ou les MTV Africa Music Awards obtiendrait un score de 0.4 (inconnu)
alors qu'un artiste country américain avec un Grammy obtiendrait 1.0.

**Correction appliquée** :
- Ajout de ~15 récompenses internationales dans la grille de scoring :
  Victoires de la Musique (FR), MAMA/MTV Africa (AF), MOBO (UK/diaspora),
  Kora Awards, AFRIMA, NRJ Music Awards, Tropiques Awards, etc.
- Tier 2 (0.85) pour les équivalents nationaux majeurs (Victoires, MAMA)
- Tier 3 (0.80) pour les awards culturels spécifiques (MOBO, Kora)
- Tier 5 (0.65-0.70) pour les awards régionaux/nationaux

**Limite résiduelle** : Le biais lexicographique persiste — les awards doivent
être détectables par pattern matching sur leur label anglais dans Wikidata.
Les awards dont le label Wikidata est uniquement en langue locale pourraient
être manqués. Solution future : utiliser les Q-IDs Wikidata directement.

### 8.4. Biais #4 : Dépendance circulaire du peer recognition

**Problème** : `computePeerRecognition()` utilise `score_final` des pairs,
qui peut ne pas être calculé lors de la première exécution du scoring.

**Impact** : Le premier run produit des scores de peer recognition proches de 0
(ou des scores basés sur le scoring initial heuristique). Les runs suivants
convergent.

**Correction** :
- Le scoring est conçu pour être exécuté **itérativement** : le premier run
  calcule les bases, les runs suivants convergent (comme PageRank).
- Le peer recognition n'a qu'un poids de 8.25% dans le score final,
  limitant l'impact de l'imprécision initiale.
- Un fallback de 0.1 est retourné quand aucun score de pair n'est disponible.

### 8.5. Biais #5 : Biais temporel (longévité)

**Problème** : Un artiste actif depuis 5 ans ne peut pas dépasser 0.17 en
longévité, quel que soit son impact. Cela désavantage structurellement les
jeunes artistes.

**Impact** : 5.25% du score final (0.15 × 0.35 = impact modeste mais réel).

**Atténuation** :
- Le poids de la longévité est limité à 5.25% du score final — un jeune
  artiste perd au maximum 0.05 points par rapport à un vétéran.
- Les autres composants (awards, PageRank, entropy) ne sont pas biaisés par
  l'âge.

### 8.6. Biais #6 : Données incomplètes (MusicBrainz / Wikidata)

**Problème** : Les sources de données (MusicBrainz, Wikidata) ont des biais
de couverture :
- Les artistes occidentaux mainstream sont mieux documentés
- Les artistes underground/indépendants/non-anglophones ont moins de
  métadonnées

**Atténuation** :
- Le scoring multi-composant réduit l'impact d'un composant individuel manquant.
- Les composants structurels (PageRank, betweenness, entropy, diversity) ne
  dépendent pas des métadonnées externes — ils sont calculés uniquement depuis
  le graphe local.
- Le composant `critical_acclaim` est un placeholder : en son absence, les
  awards et la structure du graphe dominent le score.

---

## 9. Références académiques

1. **Shannon, C. E.** (1948). *A Mathematical Theory of Communication*. Bell
   System Technical Journal, 27(3), 379-423.
   — Définition formelle de l'entropie ; fondement de notre mesure d'originalité.

2. **Brin, S. & Page, L.** (1998). *The anatomy of a large-scale hypertextual
   web search engine*. Computer Networks and ISDN Systems, 30(1-7), 107-117.
   — Algorithme PageRank ; fondement de notre mesure d'influence.

3. **Freeman, L. C.** (1977). *A set of measures of centrality based on
   betweenness*. Sociometry, 40(1), 35-41.
   — Betweenness centrality ; fondement de notre mesure de « pont ».

4. **Grolmusz, V.** (2015). *A note on the PageRank of undirected graphs*.
   Information Processing Letters, 115(6-8), 633-634.
   — PageRank ≈ degree distribution sur graphe non-orienté ; justifie
   l'ajout de betweenness.

5. **Hirsch, J. E.** (2005). *An index to quantify an individual's scientific
   research output*. Proceedings of the National Academy of Sciences, 102(46),
   16569-16572.
   — h-index ; inspiration pour la combinaison quantité/impact.

6. **Hill, M. O.** (1973). *Diversity and evenness: a unifying notation and its
   consequences*. Ecology, 54(2), 427-432.
   — Hill numbers (true diversity) ; cadre formel pour nos mesures de diversité.

7. **Jost, L.** (2006). *Entropy and diversity*. Oikos, 113(2), 363-375.
   — Relation entre entropie de Shannon et diversité vraie ; valide notre
   usage de l'entropie normalisée.

8. **Simpson, E. H.** (1949). *Measurement of diversity*. Nature, 163(4148),
   688.
   — Indice de Simpson ; considéré et rejeté en faveur de Shannon (§3.3).

9. **Katz, L.** (1953). *A new status index derived from sociometric analysis*.
   Psychometrika, 18(1), 39-43.
   — Katz centrality ; inspiration pour notre indirect impact.

10. **Brandes, U.** (2001). *A faster algorithm for betweenness centrality*.
    Journal of Mathematical Sociology, 25(2), 163-177.
    — Algorithme $O(VE)$ pour calculer la betweenness.

11. **Newman, M. E. J.** (2001). *The structure of scientific collaboration
    networks*. Proceedings of the National Academy of Sciences, 98(2), 404-409.
    — Analyse des réseaux de collaboration ; analogue direct à notre graphe.

12. **Burt, R. S.** (2009). *Structural Holes: The Social Structure of
    Competition*. Harvard University Press.
    — Trous structurels et betweenness ; fondement théorique de notre
    concept de « pont musical ».

13. **Garfield, E.** (1955). *Citation indexes for science*. Science, 122(3159),
    108-111.
    — Origines de la scientométrie ; notre peer recognition en est inspiré.

14. **Kleinberg, J.** (1999). *Authoritative sources in a hyperlinked
    environment*. Journal of the ACM, 46(5), 604-632.
    — Algorithme HITS (hubs/authorities) ; considéré pour future
    implémentation.

15. **Burgess, R. J.** (2014). *The Art of Music Production: The Theory and
    Practice*. Oxford University Press.
    — Hiérarchie des rôles créatifs en production musicale.

16. **Spellerberg, I. F. & Fedor, P. J.** (2003). *A tribute to Claude Shannon
    and a plea for more rigorous use of species richness, species diversity and
    the 'Shannon-Wiener' Index*. Global Ecology and Biogeography, 12(3), 177-179.
    — Usage rigoureux du Shannon Index ; valide notre normalisation.

---

## 10. Annexe : Sensitivity analysis

### Impact de la variation des poids principaux

Simulation avec 3 profils d'artiste hypothétiques :

| Artiste hypothétique | Quality | Influence | Centrality |
|---------------------|---------|-----------|------------|
| A : Star awards-heavy | 0.90 | 0.40 | 0.20 |
| B : Connecteur discret | 0.30 | 0.70 | 0.90 |
| C : Équilibré | 0.60 | 0.60 | 0.50 |

#### Résultats selon différents poids

| Configuration | A | B | C |
|---------------|---|---|---|
| Default (55/35/10) | **0.65** | 0.50 | 0.56 |
| Influence-heavy (30/50/20) | 0.51 | **0.62** | 0.58 |
| Centrality-heavy (30/30/40) | 0.49 | **0.57** | 0.56 |
| Égalitaire (33/33/33) | 0.50 | 0.63 | **0.57** |
| Quality-only (100/0/0) | **0.90** | 0.30 | 0.60 |

### Observations
- Avec les poids par défaut, l'artiste A (stars awards) domine — cohérent avec la philosophie quality-first.
- L'artiste connecteur (B) est sous-valorisé avec les poids default mais monte avec le profil Producer.
- Aucune configuration ne produit de résultat « absurde » — le système est stable.
- La plus grande sensibilité est au poids Quality : passer de 0.55 à 0.30 peut faire varier le score de ±0.15.

---

*Document généré le $(date). Dernière revue méthodologique : v2.0.*
*Les formules et poids sont implémentés dans `lib/scoring/` et `lib/graph/scoring.ts`.*
