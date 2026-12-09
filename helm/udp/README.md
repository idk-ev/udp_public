# UDP Helm Chart

Helm-Chart der **Urbanen Datenplattform (UDP)** – FIWARE-basierte Smart-City-
Plattform (NGSI-LD Context Broker, IoT, API-Gateway, Identität, Persistenz,
Anwendungsdienste). Funktional äquivalent zu den Kustomize-Manifesten unter
`kubernetes/base/`, jedoch parametrierbar und mit Sicherheits-Härtung.

## Schnellstart

```bash
cd helm/udp
helm lint .
helm upgrade --install udp . -n udp --create-namespace
kubectl -n udp get pods -w
```

Vollständige, sicherheitsorientierte Anleitung: **[DEPLOY.md](DEPLOY.md)**.

## Struktur

```
helm/udp/
├── Chart.yaml
├── values.yaml                 # alle Parameter + Sicherheits-Defaults
├── values-prod.example.yaml    # Vorlage für Produktion (kopieren -> values-prod.yaml)
├── DEPLOY.md                   # Schritt-für-Schritt-Deployment
├── files/                      # gebündelte Configs (APISIX, Keycloak, Postgres)
└── templates/
    ├── _helpers.tpl
    ├── serviceaccount.yaml
    ├── secrets.yaml            # generiert ODER extern (secrets.create)
    ├── configmaps.yaml
    ├── persistence.yaml        # mongo (StatefulSet, optional Replica Set)
    ├── timescale.yaml          # PostgreSQL als CloudNativePG-Cluster (+ Migration)
    ├── context-broker.yaml     # orion-ld + mintaka
    ├── iot.yaml                # mosquitto + iot-agent-json + frost
    ├── api-identity.yaml       # apisix + keycloak
    ├── catalog.yaml            # ckan + solr + redis (ckan.enabled)
    ├── geo.yaml                # geoserver (+ masterportal, optional)
    ├── apps.yaml               # node-red (Upstream-Image) + connectors + cockpit
    ├── backup.yaml             # DB-Backup nach S3: ObjectStore + ScheduledBackup (backup.enabled)
    ├── ingress.yaml
    ├── networkpolicy.yaml      # default-deny + segmentierte Freigaben
    ├── pdb.yaml
    └── NOTES.txt
```

## Eigene Images

Diese Images sind Eigenbau und werden von
[`.github/workflows/build-images.yml`](../../.github/workflows/build-images.yml)
nach `ghcr.io/idk-ev/udp/…` gebaut und gepusht:

| Value | Image | Warum kein Upstream-Image |
|-------|-------|---------------------------|
| `cockpit.image` | `cockpit` | Eigenentwicklung (SPA + nginx-Konfiguration) |
| `ckan.image` | `ckan-dcat` | CKAN 2.10 plus `ckanext-dcat` für DCAT-AP.de |
| `timescale.image` | `postgres-timescale-cnpg` | PostGIS **und** TimescaleDB Apache Edition als CloudNativePG-Image; Mintaka braucht `last()` |
| `timescale.legacy.image` | `postgres-timescale-oss` | dasselbe für docker compose und das alte StatefulSet während der Migration (DEPLOY.md §10a) |

Registry und Tag stehen für alle an **einer** Stelle:

```yaml
global:
  udpRegistry: "ghcr.io/idk-ev/udp"   # eigene Registry? nur hier ändern
  udpTag: "main"                      # "1.0.0" für ein Release
```

Pro Image überschreibbar – so pinnt man in Produktion einzelne Digests:

```yaml
cockpit:
  image:
    tag: "1.0.0@sha256:…"   # registry bleibt global.udpRegistry
    # registry: "harbor.example.org/udp"   # nur dieses Image woanders
```

`global.imageRegistry` betrifft ausschließlich die **Upstream**-Images
(Orion-LD, Keycloak, APISIX …) – `udpRegistry` ist bereits ein vollständiger
Registry-Pfad und wird nicht zusätzlich präfigiert.

## Abschaltbare Komponenten

| Value | Default | Wirkung |
|-------|---------|---------|
| `ckan.enabled` | `true` | CKAN + Solr + Valkey, Gateway-Route `/catalog`, Ingress-Pfad `/catalog` |
| `geoserver.enabled` | `true` | GeoServer, Gateway-Route `/geoserver` |
| `masterportal.enabled` | `false` | Geoportal – braucht ein Image mit fertigem Portal-Build |
| `backup.enabled` | `false` | Datenbank-Backup in S3-kompatiblen Speicher (WAL-Archiv + tägliche Basissicherung, PITR); braucht `backup.destinationPath`/`existingSecret`, s. DEPLOY.md §2 |

Ein `false` entfernt jeweils auch die zugehörige APISIX-Route und den
Ingress-Pfad – es bleibt keine Route stehen, die ins Leere zeigt.

## Wichtige Parameter (Auszug)

| Value | Default | Zweck |
|-------|---------|-------|
| `secrets.create` | `true` | Chart erzeugt starke Zufallspasswörter (Default, auch Prod) |
| `secrets.passwordLength` | `32` | Länge der generierten Passwörter (alphanumerisch) |
| `ingress.host` | `udp.example.org` | öffentliche Domain |
| `ingress.apiPaths` | `/ngsi-ld`, `/temporal`, … | Pfade, die direkt auf APISIX gehen (müssen den APISIX-Routen entsprechen) |
| `keycloakApp.relativePath` | `/auth` | Kontextpfad von Keycloak (`KC_HTTP_RELATIVE_PATH`) **und** Ingress-Pfad |
| `keycloakApp.extraRedirectUris` | `[]` | zusätzliche Redirect-URIs des Clients `udp-cockpit` (der Ingress-Host ist immer eingetragen) |
| `cockpit.publicUrl` | `""` | öffentliche Basis-URL für SPA-Konfiguration und Redirect-URIs (leer → aus `ingress.host`) |
| `cockpit.extraModuleUrls` | `{}` | zusätzliche Ziele der Modul-Kacheln (z. B. Node-RED, Uptime Kuma aus `monitoring/`) |
| `cockpit.tenants` | Standard/lkrt/lktue | Mandanten-Auswahl im Cockpit |
| `cockpit.legal.impressumUrl` / `datenschutzUrl` | `""` | Impressum/Datenschutzerklärung des Betreibers in der Fußzeile aller Seiten (`https://…`, `http://…` oder `/pfad`; leer = kein Link), s. `docs/betrieb.md` |
| `cockpit.analytics.headHtml` | `""` | Einbettungscode einer beliebigen Webanalyse, unverändert in den `<head>` aller öffentlichen Seiten eingefügt (leer = keine), s. `docs/betrieb.md` |
| `cockpit.analytics.includeCockpit` | `false` | Einbettungscode auch im Cockpit ausführen (dort laufen Admin-Sitzungen) |
| `cockpit.branding.logo` | leer | Logo im Kopf der öffentlichen Seiten und im Cockpit: `data` (base64, ≤ 128 KiB – Release-Secret von Helm fasst 1 MiB), `type` (PNG/SVG/WebP/JPEG), `alt`, `href`; s. `docs/betrieb.md` |
| `cockpit.branding.favicon` | leer | Favicon aller Seiten (`/favicon`): `data` (base64, ≤ 64 KiB), `type` (PNG/SVG/ICO); leer → Plattform-Icon |
| `cockpit.gatewayUpstream` | `""` | FQDN von APISIX für den nginx-Proxy im Cockpit (leer → `apisix.<ns>.svc.cluster.local:9080`) |
| `cockpit.connectorsUpstream` | `""` | wer `/abfahrten` und `/warnungen.ics` beantwortet (leer → `connectors.<ns>.svc.cluster.local:1880`); `cockpit.endpoints` gibt es nicht mehr |
| `cockpit.pinUpstreams` | `true` | bei leerem `gatewayUpstream`/`connectorsUpstream` löst das Cockpit den Service-Namen einmal beim Start auf und spricht die ClusterIP an (kein DNS zur Laufzeit); `false` → nginx löst zur Laufzeit auf |
| `connectors.enabled` | `true` | Konnektordienst: die Ingestion (eine Replik, `Recreate`); `false` nur zusammen mit `connectors.disableIngestion: true` |
| `connectors.image` | `udp-connectors` | Image des Konnektordienstes samt Registry |
| `connectors.hystreetApiToken` / `.hystreetExistingSecret` | `""` | hystreet-Token bzw. vorhandenes Secret (Schlüssel `HYSTREET_API_TOKEN`), genau eines; `nodeRed.hystreet*` wird weiter gelesen |
| `nodeRed.image` | `nodered/node-red:4.1.17-22` | Upstream-Image; Beispielfluss (deaktiviert) und `settings.js` aus der ConfigMap `node-red-config` |
| `nodeRed.adminAuth` | leer | Anmeldung am Editor (`username` + bcrypt-`passwordHash` oder `existingSecret`); Pflicht, bevor der Editor irgendwo veröffentlicht wird |
| `connectors.dbHost` / `orionUrl` | `timescale` / `http://orion-ld:1026` | Ziele des Dienstes; DB-Zugang aus dem DB-Secret |
| `ingress.clusterIssuer` | `letsencrypt` | cert-manager für TLS |
| `networkPolicies.enabled` | `true` | Netzsegmentierung (CNI mit Policy nötig) |
| `networkPolicies.strictEgress` | `false` | zusätzlich Egress-Default-deny (Internet nur für `internetEgress.components`) |
| `networkPolicies.monitoringNamespaceLabel` | `{}` | Namespace des Monitorings (Uptime Kuma, Prometheus) |
| `networkPolicies.extraFrom` | `{}` | zusätzliche Aufrufer pro Komponente |
| `<komponente>.probes` | je Dienst | Startup-/Readiness-/Liveness-Probe, `null` schaltet ab |
| `orionLd.reqTimeout` / `maxConnections` | `60` / `900` | hält Orion-LD unter FD_SETSIZE (1024) |
| `global.spread.mode` | `preferred` | Anti-Affinität replizierter Dienste; `required` = nie zwei Replikate auf einem Knoten (pro Komponente `<komponente>.spread.mode`, s. DEPLOY.md §10b) |
| `mongo.replicaSet.enabled` / `name` | `false` / `rs0` | MongoDB als Replica Set; bestehende Installation per `helm upgrade` umstellbar (DEPLOY.md §10b) |
| `mongo.replicas` | `1` | Datenmitglieder des Replica Sets (> 1 nur mit `replicaSet.enabled`; 3, oder 2 mit Arbiter) |
| `mongo.replicaSet.arbiter.enabled` | `false` | Arbiter als dritte Stimme ohne Daten; eigene `nodeSelector`/`tolerations`/`affinity`/`priorityClassName`/`resources` |
| `<komponente>.rollingUpdate` | – | `{maxSurge, maxUnavailable}`; Default 1/0, mit `spread.mode: required` 0/1 |
| `mongo.indexes.enabled` | `true` | Hook-Job legt nach Install/Upgrade Indizes in `orion` und allen `orion-<mandant>`-DBs an |
| `mongo.indexes.entities` | `udp_type_ags` | Indizes auf `entities` (`name`, `key` als Liste von `[feld, richtung]`); geänderte Schlüssel brauchen einen neuen Namen |
| `apisix.rateLimit.rate` / `burst` | `30` / `150` | Anfragen/s je Client auf `/ngsi-ld` und `/temporal`, darüber HTTP 429 |
| `cockpit.trustedProxies` | `[]` | Proxy-Netze, deren X-Forwarded-For für die Client-IP gilt (leer = alle privaten Netze) |
| `cockpit.dashboardAuth.enabled` | `true` | Hauptdashboard `/dashboard.html` mit Basic Auth; `false` → kein Secret, kein Mount, die Seite antwortet mit 404 |
| `cockpit.dashboardAuth.username` | `betrieb` | Benutzer der vom Chart erzeugten Anmeldung (Secret `udp-dashboard-auth`: `username`, `password`, `htpasswd`; Passwort zufällig, über `lookup` stabil), s. `docs/betrieb.md` |
| `cockpit.dashboardAuth.existingSecret` | `""` | eigenes Secret mit Schlüssel `htpasswd` statt des erzeugten |
| `admin.enabled` | `false` | Verwaltungsoberfläche (eigener Host, eigene Datenbank `udp_admin`, Rolle `udp_admin`), s. `docs/betrieb.md` |
| `admin.host` | `""` | Host der Oberfläche, z. B. `admin.example.org`; Pflicht mit `admin.enabled`, verschieden von `ingress.host` |
| `admin.ingress.enabled` / `.className` / `.tls.secretName` / `.annotations` | `true` / `ingress.className` / `udp-admin-tls` / nginx-Weiterleitung auf https | eigener Ingress; `false` bei eigenem TLS-Proxy |
| ConfigMap `udp-city-blocks` | wird nur mit `admin.enabled` angelegt, ohne Daten und mit `resource-policy: keep` | gesperrte Seiten; schreibt die Oberfläche über den ServiceAccount `udp-admin`, gemountet im Cockpit |
| `admin.clientAddress.header` / `.xffDepth` | `x-forwarded-for` / `1` | Client-Adresse für die Sperre bei Fehlversuchen; `xffDepth` = Anzahl vertrauenswürdiger Proxys |
| `global.priorityClassName` / `nodeSelector` / `tolerations` | leer | Scheduling-Vorgaben für alle Pods |
| `global.imageRegistry` | `""` | Registry-Prefix für Upstream-Images (Mirror) |
| `global.udpRegistry` | `ghcr.io/idk-ev/udp` | Registry der eigenen Images |
| `global.udpTag` | `main` | Tag der eigenen Images |
| `global.storageClass` | `""` | StorageClass für alle PVCs |

Alle Parameter mit Kommentaren siehe [values.yaml](values.yaml).

## Sicherheit auf einen Blick

- Container: `drop ALL caps`, `no privilege escalation`, `seccomp RuntimeDefault`;
  Non-Root wo das Image es erlaubt (DBs, Keycloak, Mosquitto, Node-RED,
  Konnektordienst mit read-only Root-Dateisystem).
- NetworkPolicies: Default-deny-Ingress, jede Komponente nur für ihre
  tatsächlichen Aufrufer und Ports, extern nur Cockpit/APISIX/Keycloak über den
  Ingress-Controller.
- Resilienz: Probes für jeden Dienst, PDBs und Verteilung über Knoten/Zonen für
  replizierte Dienste, geordnetes Herunterfahren (preStop-Verzögerung vor
  Gateway/Cockpit/Orion-LD/Mintaka). PostgreSQL als CloudNativePG-Cluster mit
  Standby in einer zweiten Zone und automatischer Umschaltung.
- ServiceAccount ohne API-Token-Mount.
- Secrets: interne App-zu-App-Zugangsdaten (DB, Keycloak-Admin) werden beim
  ersten Install als starke Zufallspasswörter erzeugt und stabil gehalten –
  nichts einzutragen, keine Klartext-Passwörter in Git. Externe Verwaltung
  (SealedSecrets/ESO/Vault) optional per `secrets.create: false`.
- Ingress erzwingt TLS + Security-Header.

Produktions-Härtung: Checkliste in [DEPLOY.md](DEPLOY.md#12-h%C3%A4rtung-f%C3%BCr-den-produktivbetrieb-checkliste).
