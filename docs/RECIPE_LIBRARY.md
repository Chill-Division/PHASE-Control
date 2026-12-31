# Strategy library

The library stores copies of the irrigation strategies you author. Live room libraries start empty and do not contain publisher-endorsed or guide-derived numbers.

Open **Library** on **Strategy → Schedule**. **Save this schedule** keeps a named copy, **Open** shows what a copy holds, and **Load into the schedule** puts one on the page. Loading one keeps the current zone start dates and needs the same zones. Changes you haven't saved are only replaced once you tick that they may be. An armed or running schedule can't be loaded over.

The library belongs to this browser and this site, separated by room. It is not an HA backup or shared multi-user database. Download important copies, and use **Import a file** to bring one in. Clearing browser storage can remove the library. An unavailable or malformed library must be recovered explicitly rather than silently overwritten.

Loading or saving a copy never calls an irrigation service. The schedule's own **Save** keeps it in HA, and arming remains a separate action. Look over the chart, the zones, the dates and any problems it lists before using a loaded schedule.

## Reference sources

These links identify the requested publications. They do not establish endorsement, numerical equivalence or a validated controller configuration.

| Reference | Publisher link | Verification on 8 September 2026 |
| --- | --- | --- |
| Athena, *Precision Irrigation Strategy* | [Official support article](https://support.athenaag.com/hc/en-us/articles/25975395644315-Precision-Irrigation-Strategy) | Article identifies Taylor Rauls and a 22 May 2024 update. Its publisher PDF is accessible; a numbered edition was not verified. |
| CCI Black Book / *Crop Steering Super System E-Book* | [Official CCI publisher](https://ccibook.com/pages/crop-steering-super-system-e-book) | The free e-book offer is distinct from the physical Black Book and its download form requests contact details. No form was submitted; no ungated publisher PDF or numbered edition was verified. |
| *@DANKEMSHUNTER Feed Program* | [Indexed Athena publisher asset](https://store.athenaag.com/SSP%20Applications/NetSuite%20Inc.%20-%20SCS/SuiteCommerce%20Standard/athena/assets/Dankemshunter%20Feed%20Program.pdf) | The original publisher URL was identified, but a fresh request returned HTTP403. Current direct access and edition remain unverified. |

The application does not infer undocumented settings from a publication name. Its validator checks supported fields, bounds and strategy structure; that is software validation, not agronomic validation.
