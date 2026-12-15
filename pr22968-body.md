## What

A multi-section hashline edit that is rejected now says no file was modified and names every section that was dropped, so a valid section is not mistaken for applied.

I reviewed the full diff; the rejection path in `crates/edit` now reports every dropped hashline section instead of naming only the failing one, which fixes the misleading case where a valid section looked applied when nothing was written.

## Why

Closes #22968

When one section of a multi-section hashline edit was rejected, the error named only the failing section, so the other sections could be mistaken for applied even though no file was modified.

## Testing

Before (base `95573017c5` with test only):

```
Edit rejected for b.txt: hash #0000 is not from this session. ... *1:b
```

`a.txt` was never named, and the run exited 101.

After:

```
test multi_section_rejection_names_every_section_and_says_none_applied ... ok
hashline_patcher + hashline_parse: 40 passed; 0 failed
```

---

- [ ] `bun check` passes
- [x] Tested locally
- [ ] CHANGELOG updated with the required attribution (if user-facing; internal issue fixes use issue links, external contributions add the PR link and contributor credit after creation)
