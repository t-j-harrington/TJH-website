---
title: OpenAPI spec review
description: I have worked as a Technical Writer at Navro since November 2024.
banner:
  content: |
    This site is under construction.
    
    Check back over the course of Q4 2026 as I update it.
---

Navro's product had two ways you could use it: through a user-friendly UI or through an API. Navro was onboarding a growing number of clients...

The API was updated and maintained by multiple different teams across the business, which was moving quickly. Many of the developers building the product were time-constrained and often English wasn't their first language. This meant that often key fields of API endpoints such as the `summary` and `description` fields lacked detail or boilerplate text was left in them.

Additionally, certain endpoints should have only been shown to certain clients or internal readers. Over several documentation migrations and years, certain endpoints were not being tagged for role-based access control (RBAC) correctly.

The API specs were synced into the documentation through a GitHub action that ran whenver there was a production release. This meant that in order to update the
