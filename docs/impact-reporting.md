# Impact reporting: internal data notes

The six initial impact values in `srca-website/content.mjs` are legacy program figures supplied for the November 2026 site content. They are editorial figures and have not been independently audited. Administrators can update and publish them under Site content; their published versions are stored in `content_items` and `content_versions`, including image bytes and MIME type in the existing `story_photo` columns.

The public approved field report total is calculated from distinct `field_entries.client_id` values where `review_status = 'approved'`. Pending and rejected entries and entries tied to demo businesses are excluded. The total is never sourced from editable impact content.

The Solomon Islands map uses the bundled GeoJSON and draws the map, labels, and legend without a tile service. Map markers come only from the public results endpoint, which reads active businesses and projects and approved business reports. If the API is unavailable or has no records, the map displays its geography and legend without synthetic markers.

The map coastline source credit remains recorded in source documentation: Solomon Islands National Statistics Office and UN OCHA, via geoBoundaries (CC BY 3.0 IGO), simplified. Temotu is displayed in a reduced-scale inset.
