# Geoblocking

NPMplus can block or allow traffic by country using the MaxMind GeoLite2 Country database. Geoblocking is configured per access list.

## Setup

1. Deploy a **geoipupdate** container so the database is available at `/data/geoip/GeoLite2-Country.mmdb`. The repository's `compose.yaml` ships a `geoipupdate` service example — create free MaxMind credentials [here](https://www.maxmind.com/en/geolite2/signup), add the service, and restart NPMplus.

   If an access list turns on geoblocking while the database is missing, NPMplus reports:

   `Geoblocking requires /data/geoip/GeoLite2-Country.mmdb, place it there and restart NPMplus`

2. Open the access list and use the **Countries** tab to choose the countries to block or allow. Each access list runs in an allow or deny geoblocking mode over its country set.

## Notes

- An allow rule cannot currently whitelist specific IPs of otherwise blocked countries; handle those with separate rules or access lists.
- geoipupdate refreshes the database on a schedule; restart NPMplus after the first download so nginx loads it.
