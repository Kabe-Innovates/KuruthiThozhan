# Requirements Document

## Introduction

KuruthiThozhan (குருதித்தோழன் — "Blood Companion") is a zero-friction, instant blood donation alert system that bridges the gap between verified hospital emergencies and local, willing donors. It operates as a messaging-based bot across platforms (Telegram, WhatsApp, Discord) to register donors effortlessly and allow hospitals to instantly broadcast verified requests to exact blood-type matches in the vicinity. The system prioritizes speed, privacy, and verification to overcome the critical delays and privacy invasions of current methods (social media spam, complex native apps).

## Glossary

- **Bot**: The messaging-based automated agent deployed on Telegram, WhatsApp, or Discord that handles donor registration, hospital interactions, and alert broadcasting
- **Donor**: A registered individual who has provided blood type, location, and availability information and is willing to donate blood
- **Hospital**: A verified medical institution authorized to broadcast blood donation requests through the system
- **Blood_Request**: A verified emergency request from a Hospital specifying blood type, units needed, urgency level, and location
- **Alert**: A notification sent by the Bot to matched Donors in response to a Blood_Request
- **Donor_Profile**: The stored information about a Donor including blood type, location coordinates, availability status, and contact preferences
- **Vicinity**: A configurable geographic radius around the Hospital from which Donors are matched
- **Platform**: A messaging service (Telegram, WhatsApp, or Discord) through which the Bot operates
- **Verification**: The process of confirming a Hospital's identity and authorization to use the system
- **Availability_Status**: A Donor's current state indicating whether the Donor is eligible and willing to donate (available, unavailable, cooldown)
- **Cooldown_Period**: The minimum time a Donor must wait between donations (typically 56 days for whole blood)
- **Match**: A Donor whose blood type is compatible with a Blood_Request and who is within the defined Vicinity and has an available Availability_Status

## Requirements

### Requirement 1: Donor Registration

**User Story:** As a potential blood donor, I want to register through a simple messaging conversation, so that I can be alerted when my blood type is needed nearby without downloading a separate app.

#### Acceptance Criteria

1. WHEN a user sends a registration command to the Bot, THE Bot SHALL initiate a registration flow that sequentially prompts for blood type, location, and consent confirmation
2. THE Bot SHALL support registration on Telegram, WhatsApp, and Discord platforms using the same sequence of prompts and validation rules
3. WHEN the Donor provides a blood type, THE Bot SHALL validate that the value matches one of the eight standard types (A+, A-, B+, B-, AB+, AB-, O+, O-) using case-insensitive matching
4. IF the Donor provides a blood type value that does not match any of the eight standard types, THEN THE Bot SHALL reject the input, display the list of valid blood type options, and re-prompt the Donor for a valid blood type up to a maximum of 3 attempts
5. WHEN the Donor provides location information, THE Bot SHALL accept either a shared GPS location or a manually entered city/area name of at most 100 characters
6. IF the Donor provides a location value that cannot be resolved to a known city or area, THEN THE Bot SHALL inform the Donor that the location was not recognized and re-prompt for a valid location up to a maximum of 3 attempts
7. WHEN the Bot prompts for consent, THE Bot SHALL present an explicit yes/no confirmation requesting the Donor's agreement to receive blood donation alert messages, and SHALL only complete registration if the Donor responds affirmatively
8. WHEN registration is complete, THE Bot SHALL confirm registration with a summary of the stored Donor_Profile including blood type, location, and consent status, along with instructions for updating preferences
9. IF a user attempts to register with an already-registered platform account, THEN THE Bot SHALL inform the user of existing registration and offer profile update options
10. IF the Donor does not respond to a registration prompt within 15 minutes, THEN THE Bot SHALL cancel the in-progress registration, discard any partially collected data, and inform the Donor that they may restart registration at any time

### Requirement 2: Donor Profile Management

**User Story:** As a registered donor, I want to update my availability, location, and preferences at any time, so that I only receive alerts when I am genuinely able to donate.

#### Acceptance Criteria

1. WHEN a Donor sends an update command, THE Bot SHALL allow modification of location, availability status, and notification preferences, and SHALL confirm the updated values back to the Donor within the same conversation
2. THE Bot SHALL allow Donors to set Availability_Status to one of exactly three values: available, unavailable, or cooldown
3. WHEN a Donor sets status to cooldown, THE Bot SHALL ask for the last donation date, validate that the date is not in the future and not more than 56 days in the past, and calculate the Cooldown_Period end date as 56 days from the last donation date
4. IF a Donor provides a last donation date that is in the future or more than 56 days in the past, THEN THE Bot SHALL reject the input and prompt the Donor to enter a valid date
5. WHILE a Donor has Availability_Status set to unavailable or cooldown, THE Bot SHALL exclude that Donor from all Alert matching
6. WHEN the Cooldown_Period expires, THE Bot SHALL notify the Donor and automatically set the Availability_Status back to available within 24 hours of the expiration time
7. WHEN a Donor requests deletion of their Donor_Profile, THE Bot SHALL prompt for explicit confirmation before proceeding, and upon confirmation SHALL permanently remove the Donor_Profile and all associated data including blood type, location, availability status, and donation history

### Requirement 3: Hospital Verification and Onboarding

**User Story:** As a hospital administrator, I want to register and verify my hospital on the platform, so that I can broadcast legitimate blood requests to nearby donors.

#### Acceptance Criteria

1. WHEN a hospital representative initiates registration, THE Bot SHALL collect hospital name, official registration number, address, primary phone number, and official email address
2. IF a hospital has not completed Verification successfully, THEN THE Bot SHALL reject any attempt by that hospital to broadcast a Blood_Request
3. WHEN a hospital submits registration, THE Bot SHALL verify the hospital's registration number against a known registry or require manual admin approval, and SHALL complete the verification decision within 48 hours of submission
4. IF a hospital fails Verification, THEN THE Bot SHALL reject the registration, provide a reason for rejection via message to the registering representative, and allow re-submission after the issue is corrected
5. WHEN Verification is successful, THE Bot SHALL issue the Hospital a unique authorization token that expires after 365 days and notify the registering representative of successful verification
6. WHEN a hospital administrator adds a staff member, THE Bot SHALL authorize that staff member to broadcast requests on behalf of the Hospital, up to a maximum of 10 authorized staff members per Hospital account
7. IF the registration number format does not match the expected pattern for the registry, THEN THE Bot SHALL reject the submission at input time and indicate the expected format to the representative

### Requirement 4: Blood Request Creation and Broadcasting

**User Story:** As a verified hospital staff member, I want to create and broadcast an emergency blood request, so that compatible donors nearby are alerted immediately.

#### Acceptance Criteria

1. WHEN a verified Hospital staff member submits a Blood_Request, THE Bot SHALL collect blood type needed (from the set of standard ABO-Rh blood types), number of units (between 1 and 20 inclusive), urgency level (critical, urgent, or routine), and hospital location
2. WHEN a Blood_Request is submitted for broadcasting, THE Bot SHALL validate that all required fields (blood type, number of units, urgency level, hospital location) are present and within valid ranges before proceeding
3. IF a Blood_Request fails validation due to missing or invalid fields, THEN THE Bot SHALL reject the request and indicate which fields are missing or invalid without broadcasting to any Donors
4. WHEN a valid Blood_Request is submitted, THE Bot SHALL identify all Donors who are a Match (compatible blood type, within the default Vicinity radius of 10 km from the hospital, and available — defined as having an eligible donation status and not currently committed to another active request)
5. WHEN matched Donors are identified, THE Bot SHALL send an Alert to each matched Donor within 30 seconds of request submission
6. WHEN an Alert is sent to a matched Donor, THE Bot SHALL include the hospital name, blood type needed, urgency level, distance from Donor, and response actions allowing the Donor to accept or decline the request
7. IF no Donors are found within the default Vicinity, THEN THE Bot SHALL expand the search radius in 5 km increments up to a maximum of 50 km and notify the Hospital of each expanded search radius
8. IF no Donors are found after expanding to the maximum search radius, THEN THE Bot SHALL notify the Hospital staff member that no compatible donors were found within the maximum search area

### Requirement 5: Donor Response Handling

**User Story:** As a donor receiving an alert, I want to quickly accept or decline the request, so that the hospital knows who is coming and can seek alternatives if needed.

#### Acceptance Criteria

1. WHEN a Donor receives an Alert, THE Bot SHALL present accept and decline as single-tap response options within the Alert message
2. WHEN a Donor accepts an Alert, THE Bot SHALL prompt the Donor for an estimated arrival time in minutes, notify the Hospital with the Donor's name and estimated arrival time, and provide the Donor with the hospital name and directions
3. WHEN a Donor declines an Alert, THE Bot SHALL record the decline, maintain the Donor's eligibility for future alerts, and continue matching other available Donors for the same Blood_Request
4. IF a Donor does not respond to an Alert within 15 minutes, THEN THE Bot SHALL mark the Alert as expired for that Donor, notify the Donor that the alert has expired, and continue matching other available Donors
5. WHEN the number of accepted Donors for a Blood_Request reaches the required donor count specified by the Hospital, THE Bot SHALL notify remaining unresponded Donors that the request has been fulfilled and stop sending alerts for that Blood_Request
6. THE Bot SHALL allow the Hospital to close a Blood_Request manually at any time
7. WHEN a Hospital manually closes a Blood_Request, THE Bot SHALL notify all Donors who have accepted but not yet arrived that the request has been closed, and stop sending alerts to unresponded Donors for that Blood_Request

### Requirement 6: Privacy and Data Protection

**User Story:** As a donor, I want my personal data and location kept private, so that only verified hospitals can reach me during genuine emergencies.

#### Acceptance Criteria

1. THE Bot SHALL store Donor location data in encrypted form at rest and use it solely for Vicinity matching
2. IF a Donor has not accepted an Alert, THEN THE Bot SHALL not share the Donor's contact information, platform identifier, or location with the requesting Hospital
3. WHILE a Donor has not accepted an Alert, THE Bot SHALL present the Donor to the Hospital only as an anonymized count of available matches
4. WHEN a Donor accepts an Alert, THE Bot SHALL share only the Donor's platform identifier with the requesting Hospital, and SHALL not share the Donor's location coordinates
5. WHEN Donor interaction history reaches 90 days of age, THE Bot SHALL automatically purge that history, where interaction history includes Alert notifications received, acceptance or rejection responses, and timestamps of matches
6. WHEN a Donor requests data deletion, THE Bot SHALL remove all personal data including blood type, location, platform identifier, and interaction history within 24 hours and SHALL send a confirmation message to the Donor
7. THE Bot SHALL collect only blood type, platform identifier, and location at city or district level for Vicinity matching, and SHALL not request or store any additional personal data
8. WHEN a Donor deactivates their registration, THE Bot SHALL remove all stored personal data within 24 hours and SHALL cease including the Donor in any future Vicinity matching

### Requirement 7: Multi-Platform Support

**User Story:** As a system operator, I want the bot to function identically across Telegram, WhatsApp, and Discord, so that donors and hospitals can use their preferred messaging platform.

#### Acceptance Criteria

1. THE Bot SHALL provide registration, alert, and response functionality across all supported Platforms such that any action available on one Platform is available on all other Platforms
2. THE Bot SHALL maintain a unified Donor registry such that a Donor registered on any single Platform is discoverable and matchable for Blood_Requests originating from any Platform
3. WHEN a Blood_Request is broadcast, THE Bot SHALL send Alerts to all matched Donors across all Platforms within 5 seconds of each other
4. IF a Donor registers on multiple Platforms using the same phone number, THEN THE Bot SHALL link those accounts to a single Donor_Profile and send Alerts to only the Platform most recently designated by the Donor as preferred
5. IF a multi-Platform Donor has not set a preferred Platform, THEN THE Bot SHALL send the Alert to the Platform on which the Donor most recently interacted with the Bot
6. THE Bot SHALL adapt message formatting to each Platform's capabilities while ensuring all informational fields present in the alert content are included in every Platform's rendered message
7. IF a supported Platform is unreachable when sending an Alert, THEN THE Bot SHALL retry delivery up to 3 times over 60 seconds and, if still unsuccessful, attempt delivery on the Donor's next preferred Platform

### Requirement 8: Request Tracking and Status

**User Story:** As a hospital staff member, I want to track the status of my blood request in real time, so that I can make informed decisions about alternative sourcing.

#### Acceptance Criteria

1. WHILE a Blood_Request is active, THE Bot SHALL provide the Hospital with a status view showing the count of Alerts sent, accepted, declined, expired, and pending, updated within 30 seconds of any Donor response
2. WHEN a Donor accepts an Alert, THE Bot SHALL update the Blood_Request status within 5 seconds
3. WHEN a Donor declines an Alert or an Alert expires without response, THE Bot SHALL update the Blood_Request status within 30 seconds
4. THE Bot SHALL allow Hospital staff to view all active Blood_Requests and Blood_Requests completed within the past 7 days, including their final outcome (fulfilled, partially fulfilled, or expired)
5. WHEN all required units have been accepted, THE Bot SHALL mark the Blood_Request as fulfilled and notify the Hospital within 60 seconds
6. IF a Blood_Request remains unfulfilled after 1 hour, THEN THE Bot SHALL send an interim notification to the Hospital indicating current fulfillment progress
7. IF a Blood_Request remains unfulfilled after 2 hours, THEN THE Bot SHALL notify the Hospital with a recommendation to escalate through alternative channels

### Requirement 9: Rate Limiting and Abuse Prevention

**User Story:** As a system operator, I want safeguards against misuse, so that donors are not spammed and the system maintains trust.

#### Acceptance Criteria

1. THE Bot SHALL limit each Hospital to a maximum of 10 Blood_Requests in an open or unfulfilled state at any time
2. THE Bot SHALL limit Alerts sent to any single Donor to a maximum of 3 within any rolling 24-hour window
3. IF a Hospital attempts to create a Blood_Request that would exceed the limit of 10 open or unfulfilled requests, THEN THE Bot SHALL reject the request and send the Hospital a message indicating the active request limit has been reached
4. IF a Hospital receives negative legitimacy feedback from 5 or more distinct Donors within a 7-day rolling window, THEN THE Bot SHALL suspend the Hospital account, cancel all open Blood_Requests from that Hospital, and send a notification to the system administrator indicating the account and reason for suspension
5. WHEN a Donor receives an Alert, THE Bot SHALL provide the Donor with an option to report the request as not legitimate
6. IF a Hospital accumulates 3 or more Donor reports of illegitimacy across any of its Blood_Requests within a 30-day rolling window, THEN THE Bot SHALL flag the Hospital for administrator review
7. IF a Hospital account is suspended, THEN THE Bot SHALL reject any new Blood_Request from that Hospital and send the Hospital a message indicating the account is suspended

### Requirement 10: Blood Type Compatibility Matching

**User Story:** As a system operator, I want the matching engine to consider blood type compatibility rules, so that donors are alerted for requests where their blood can actually be used.

#### Acceptance Criteria

1. WHEN matching Donors to a Blood_Request, THE Bot SHALL apply the standard ABO/Rh red blood cell compatibility matrix for all eight blood types (A+, A-, B+, B-, AB+, AB-, O+, O-), where a Donor is compatible if their blood type can be transfused to the requested blood type (e.g., O- donates to all types, O+ donates to O+ and all Rh-positive types, A- donates to A+, A-, AB+, AB-)
2. WHEN a Blood_Request match preference is set to include compatible donors, THE Bot SHALL first send Alerts to all exact blood type matches and then send Alerts to compatible-but-non-identical matches only if the number of accepted exact-match Donors has not fulfilled the requested units within 15 minutes
3. WHEN a compatible-but-non-identical Donor receives an Alert, THE Bot SHALL include a label in the Alert stating the Donor's blood type and that the Donor is a "compatible match" rather than an "exact match"
4. WHEN a Hospital creates a Blood_Request, THE Bot SHALL prompt the Hospital to select a match preference of either "exact only" or "exact and compatible"
5. IF a Hospital does not specify a match preference, THEN THE Bot SHALL default to "exact and compatible"
6. IF no exact-match Donors are available within the Vicinity and the match preference is set to "exact only", THEN THE Bot SHALL notify the Hospital that no exact matches were found and offer the option to expand to compatible donors
