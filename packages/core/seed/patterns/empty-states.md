---
provenance:
  source: seed
---

# Empty states

Every list says what it is when it has nothing, is loading, or failed.

| State | Show | Notes |
| --- | --- | --- |
| Empty | A Status or a Banner with the next step | Under `when` the binding is empty |
| Loading | A Progress or a Text | Under `when` the binding is loading |
| Error | A Banner with a retry Button | Under `when` the binding is error |
