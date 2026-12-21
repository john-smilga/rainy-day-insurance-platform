# Rainy Day Insurance Platform

A multi-tenant insurance platform: a React web app and an Express API, running on AWS infrastructure that is defined entirely as code.

## How a request travels

The browser uses one address for everything. CloudFront serves the web app's files and passes API requests on, so the two share an origin and need no CORS.

```mermaid
flowchart TB
  browser([Browser]) -->|HTTPS| cloudfront[CloudFront]
  cloudfront -->|pages and assets| s3[(Private S3 bucket)]
  cloudfront -->|"/api/* and /health"| alb[Application Load Balancer]
  subgraph vpc ["VPC of production, two availability zones"]
    subgraph public ["Public subnets"]
      alb
      nat[NAT gateway]
    end
    subgraph private ["Private subnets"]
      api[Express API on ECS Fargate]
    end
    subgraph data ["Database subnets, no internet route"]
      production[(PostgreSQL)]
    end
    alb -->|port 4000| api
    api -->|outgoing HTTPS| nat
    api -->|"encrypted, port 5432"| production
  end
  nat --> ecr[(ECR)]
  nat --> logs[CloudWatch Logs]
  logs --> alarms[CloudWatch alarms]
  alb -->|numbers| alarms
  production -->|numbers| alarms
  alarms --> mail[Alerts by mail, SNS]
  nat --> secrets[Secrets Manager]
  nat -->|"files of claims"| documents[(Private documents bucket)]
  nat -->|"passwords and tokens"| cognito[Cognito user pool]
```

The drawing shows production. Staging, at `staging.rainydayplatform.com`, is a copy with everything of its own: CloudFront distribution, buckets, network, NAT gateway, load balancer, container, database, roles and logs. The two networks are not connected.

```mermaid
flowchart TB
  subgraph shared ["Shared"]
    images[(Image store)]
    zone[Domain and DNS]
    cluster[ECS cluster]
  end
  subgraph stagingNetwork ["Network of staging, 10.1.0.0/16"]
    stagingBalancer[Load balancer] --> stagingApi[API] --> stagingData[(PostgreSQL)]
  end
  subgraph productionNetwork ["Network of production, 10.0.0.0/16"]
    productionBalancer[Load balancer] --> productionApi[API] --> productionData[(PostgreSQL)]
  end
  images --> stagingApi
  images --> productionApi
```

The two environments share the AWS account, the image store, the domain and the ECS cluster.

- The bucket is private. Only this CloudFront distribution can read it, with signed requests.
- The container accepts traffic from the load balancer's security group and from nothing else.
- The container runs in private subnets and has no public address. It reaches the internet only through the NAT gateway, to download its image, send logs, read the database password, talk to Cognito and keep the documents of claims. Traffic to the database stays inside the network.
- Production and staging each have a PostgreSQL database on RDS. They are encrypted and have subnets of their own without a route to the internet. Each accepts connections only from the API of its own environment.
- People sign in on the site's own sign-in page. It sends the email and password to the API, which asks Cognito with the secret of its app client and keeps nothing of the password. Cognito's own login pages are not used. Each environment has a user pool of its own with a few made-up people in each of the first two companies, whose passwords Terraform makes and keeps in Secrets Manager. Nobody can sign up.
- The app client allows only a sign-in with a password and a refresh, with no OAuth, and gives the same answer for a wrong password and an unknown person. Its secret is handed to the container by ECS, and only the execution role of that environment may read it.
- The API keeps the tokens in cookies that scripts in the page cannot read, sent only over HTTPS, so the browser never holds a token. Their names start with `__Host-`, so the browser takes them only from the site itself. Two cookies are readable: when the tokens expire, and a token against cross-site requests that every change except the sign-in sends back in a header.
- A session counts only with every cookie a sign-in sets. The API checks the access and ID tokens against the keys of the user pool, and both must name the person of the session, so tokens that arrive after a sign-out count for nothing. When they expire, the web app asks for new ones once, however many requests are waiting, and tries them again. A sign-out revokes the refresh token and removes every cookie.
- Tokens are checked offline, against the keys of the user pool, so a copied cookie stays valid until its access token runs out: at most 15 minutes after the sign-out. Revoking the refresh token at Cognito is best effort: if that call fails, the cookies are still cleared, but a copied refresh token keeps working until it expires.
- Sign-in tries are limited per email, and Cognito locks an account for a while after repeated wrong passwords.
- When Cognito cannot be reached, the API says so and the web app offers no sign-in, instead of treating everyone as signed out.
- Each person belongs to one organisation, an insurance company of the database. The API keeps its own table of people, and finds the person by the email of the checked ID token, which nobody can change. Who is signed in is answered with the organisation: none when the person has no organisation, and a note when the database cannot be read right now.
- Each person has one role in their organisation: claims handler, adjuster, claims manager or organisation admin. One map in the API says what each role may do. Every role may view the claims and their documents; handlers, adjusters and managers may also file claims, correct their incident details and upload documents; only adjusters and managers decide claims; handlers and adjusters may own claims, and only managers assign them; handlers, adjusters and managers move a claim's stage before its decision, and only managers move it on after the decision; handlers, adjusters and managers add conditions to a claim, change their owner and due date and mark them received, adjusters and managers clear them, and only managers waive them; managers and admins keep the organisation's condition library; handlers, adjusters and managers add notes to a claim, and every role reads them. The admin may view claims and their documents and works none of them, which keeps that role apart from the people who decide claims. The API reads the role with the organisation on every request, checks it on every organisation route before it looks at the input or a claim, and sends the person's permissions with who is signed in. A refused action gets a 403 that names no permission.
- The data of an organisation is asked for at an address that names it, such as `/api/v1/organisations/1/overview`. It needs a session, and the organisation in the address must be the person's own. The id of another organisation gets the same answer as one that does not exist. The organisation never comes from the body or a query string.
- Signed in, the start page shows the person's organisation with only its own policies and claims, or a message when the person has no organisation or its data cannot be loaded. A signed-in person never sees the overview of every company, which is shown only without a sign-in and names each company with its number of policies, never a claim. While the session is being checked again, the organisation's data is hidden, and an answer that arrives late for an earlier session is never shown.
- The claims of an organisation are at `/api/v1/organisations/{id}/claims`: a list, one claim by its id, and filing a new one. A claim of another organisation gets the same answer as one that does not exist. A new claim names a policy by its number, which must belong to the same organisation, and is stored as open, reported on the web that day. It records who filed it: the signed-in person, looked up inside the same organisation, never a name taken from the request. Claims filed before this was recorded name nobody.
- A claim filed at `/api/v1/organisations/{id}/claim-filings` also records the incident: the day it happened, on or before the day it is reported, where it happened, in up to 200 characters, and its cause, from a fixed list. Each claim shows the cover limit and the deductible of its policy's product, and two deadlines the database sets when the claim is filed: the day by which someone should own it and the day by which it should be decided, counted from the report day with the organisation's own number of days, or 1 and 30 by default. A deadline is done once the claim has an owner or a decision, and overdue from the day after it.
- While a claim is undecided, the people whose role allows it correct its incident details at `PATCH /api/v1/organisations/{id}/claims/{claimId}`, sending only the facts that change and the version of the details they saw. The database alone moves the version, by one whenever a fact really changes, so of two corrections at the same moment only the first succeeds and the second is told someone changed the details first. A recorded fact can be corrected but never emptied. A decision may name the version too, and is refused when the details changed since, so nobody decides on details they never saw.
- The list is newest first and comes in pages of up to 50. Each page ends with an opaque cursor for the next one, which holds where the page stopped and the filters it was made with, so pages never skip or repeat a claim, and a cursor used with another filter is refused. The list can also show only the claims the signed-in person owns, or only those nobody owns, and says which owner filter it applied.
- An open claim, or one in review, can be approved or rejected once, each through an action of its own at `/api/v1/organisations/{id}/claims/{claimId}/approve` and `.../reject`, never by editing its status. The decision may carry a note of up to 1,000 characters, and stores the day and the person who made it. It is one database statement that changes the claim only while it is undecided, so of two people deciding at the same moment only the first succeeds and the second is told the claim was already decided. The person who filed a claim can never decide it, which the decision statement itself refuses; a claim with no recorded filer can be decided by anyone whose role allows it. Claims decided before people could sign in name nobody. An approval is refused while a blocking condition of the claim is open or received, by the decision statement and by a trigger of the database that holds for every writer, an older API included; a rejection never waits for conditions.
- Each claim has a stage beside its decision status: filed, gathering evidence, in review, decided, paying or closed. The status keeps its meaning, so older clients read claims as before. The database sets the stage itself: filed when a claim is filed, and decided when the claim is approved or rejected, whichever version of the API decides it. People move the stage through an action of its own at `.../claims/{claimId}/stage`, naming the stage they saw: from filed to gathering evidence or in review, between gathering evidence and in review, and after the decision from decided to paying for an approved claim, to closed for a rejected one, and from paying to closed. It is one database statement that moves the claim only while it is still at the stage the person saw, so of two moves at the same moment only the first succeeds and the second is told someone moved the claim first. A trigger of the database refuses every other change of the stage, a stage that does not fit the status, and any change of a decision once it is made. The list shows the stage of each claim and can show only the claims of one stage.
- A claim can have conditions: what must happen before it can be approved, such as a police report for a theft, each with a title, a reason, an owner, a due date and a status, at `/api/v1/organisations/{id}/claims/{claimId}/conditions`. A blocking condition holds up the approval; one that is not blocking does not. A condition is open, received, cleared or waived, and moves only through an action of its own at `.../conditions/{conditionId}/status`: from open to received and back, from open or received to cleared or to waived, which needs a note saying why, and from cleared or waived back to open. Its owner and due date change at `PATCH .../conditions/{conditionId}`, never together with its status. Every change names the version of the condition the person saw, and the database moves the version by one on every real change, so of two changes at the same moment only the first succeeds and the second is told someone changed the condition first. A trigger of the database refuses any other move, any change of what the condition is, and any change at all once the claim is decided; it locks the claim while it checks, so a condition and an approval at the same moment are always taken in order. A claim holds at most 50 conditions, and each claim says how many of its blocking conditions are still open or received. Documents of the same claim are linked to a condition as its evidence at `POST .../conditions/{conditionId}/documents`, by handlers, adjusters and managers, while the condition is open or received and the claim undecided; one document may answer several conditions, and a condition holds at most 20 links. Linking marks an open condition received in the same transaction, by a trigger of the database, and never clears it. A link is removed at `DELETE .../documents/{linkId}`, which keeps its record with who removed it and when, and leaves the status as it is. Every link and every removal moves the condition's version by one, so a person who clears a condition from a screen that missed new evidence is told someone changed it first.

- Each organisation keeps a condition library at `/api/v1/organisations/{id}/condition-templates`: its standard conditions, each with a title, a reason, whether it blocks, an optional number of days until it is due, and whether it is active. Everyone in the organisation reads it; only managers and admins add an entry or change one at `PATCH .../condition-templates/{templateId}`, which names the version they saw, as a change of a condition does. A library holds at most 100 entries, each title once in any letter case. A new condition can start from an active entry: its title, reason, kind and due date are copied into the condition, which the person may still change before adding it, and the condition remembers which entry it started from. A later change of the entry, or turning it off, never changes a condition copied from it.
- A claim can have one owner, a claims handler or adjuster of its organisation. A new claim has none. Handlers and adjusters take a claim nobody owns at `.../claims/{claimId}/take`; managers assign, reassign and unassign any claim at `.../claims/{claimId}/assign`, choosing from the people listed at `/api/v1/organisations/{id}/claim-owners`. Each is one database statement that changes the owner only while it is still the one the person saw, so of two changes at the same moment only the first succeeds and the second is told the owner changed. The same statement records the change: the owner before, the owner after, who made it and when. The database checks that the claim, the owners and the person who made the change all belong to the same organisation.
- Each person has a list of tasks at `/api/v1/organisations/{id}/tasks`, worked out on every request from the claims and conditions as they are, so nothing about tasks is stored and a task goes as soon as its cause does. There are four kinds, each given by a permission: an open condition the person chases on an undecided claim, an undecided claim the person owns that is past its decide-by date, an undecided claim nobody owns for those who assign claims, and an undecided claim in review for those who may decide it. A claim in review goes to the adjusters who did not file it when it is theirs, nobody's, or owned by someone who cannot decide it, and to the managers only when no adjuster but its filer exists. The list is sorted by due date, oldest first, with tasks without one last, comes in pages, and can show only the overdue tasks or one kind; it always says how many tasks of each kind the person has. Each task is done through the routes of its claim or condition. Two small indexes of the database, one of the open conditions by owner and due date and one of the undecided claims by owner and decide-by date, keep the list quick.
- A claim has notes for its staff at `/api/v1/organisations/{id}/claims/{claimId}/notes`: short texts of up to 2,000 characters, newest first, in pages, each with its author and moment. Handlers, adjusters and managers add them, on decided claims too; every role reads them. A note is never changed or removed: a mistake is fixed by a later note that names the note it corrects, and both stay, the older one marked as corrected. A trigger of the database refuses every change of a note, whoever asks. Notes are for staff only and come from their own route alone: the claim, the lists, the overview, the conditions, the documents, the history and its file never hold their text.
- Every change of a claim, a document, a condition, a note or an entry of the condition library leaves one row of history: who made it, what it was, the values before and after, the organisation and the id of the request, which ties it to the request's line in the logs. Filing, changing the owner, correcting the incident details, moving the stage, uploading, adding a condition, moving its status or changing its owner or due date, linking a document to a condition or removing that link, adding a note, and adding or changing a library entry each write one; the row of a note holds the note it corrects and a SHA-256 fingerprint of its text, never the text, which proves the text kept is the one written without copying it into the history, and the history shows only that a note or a correction was added; a library entry belongs to no claim, so its rows never show in a claim's history; a decision writes two in the same transaction, the decision and its move to decided, with the same person and request, and so does a link to an open condition, its move to received and the link; a correction keeps only the facts that changed, each with its value before and after; a refused attempt changes nothing and writes none. People are named by their id, never by email. Triggers of the database write the rows in the same transaction as the change, so a change never stays without its row, whichever version of the API made it; a change from an API that names nobody is kept with an unknown author. The API only tells the database, in settings that end with the transaction, which person and which request make the change. The history begins with the state of every claim and document that was there before it, and the earlier changes of owner. Each new row of history also becomes an event, in the same transaction: a trigger on the history writes it into an outbox table, so a change never commits without its event and no route can forget one. An event holds ids and the kind of change only: its own id, the action, the moment in UTC, the organisation, the claim, the changed item, who made it, the row of history as decimal text and the request, never the values; whoever needs those reads the row. The outbox numbers its events in the order they are to be published and never starts them again, and a fill of made-up data writes its history without events.
- Each claim's history is read at `/api/v1/organisations/{id}/claims/{claimId}/history`, newest first, in pages, by everyone who can view the claim. The answer holds only a fixed list of values for each kind of change, each checked, never the description, an email or the request id, and the names of the people the page mentions. The latest change of owner that a claim shows, who made it and on which day, is read from the same history.
- The whole history of a claim is one CSV file at `/api/v1/organisations/{id}/claims/{claimId}/history/download`, for everyone who can view the claim: its summary, its documents with who uploaded them, when, and the checks they passed on upload, and every change with who made it, oldest first. The changes hold the same fixed values as the history pages, with people's names, never an account's email or an id. The file is read and written in batches, so a long history never fills the memory, and it always ends with a last row, so a file cut off on the way is never taken as whole. Every cell is quoted, and a cell that starts like a spreadsheet formula gets a tab in front, as OWASP describes for CSV files.
- A claim can hold documents: PDFs, JPEGs and PNGs of up to 10 MB, at `/api/v1/organisations/{id}/claims/{claimId}/documents`. The file goes through the API, which reads it into memory only after the session, the token against cross-site requests and the claim are checked, and takes one upload at a time.
- The API decides the type by the first bytes of the file, never by its name or what the browser says. Images are decoded with sharp under a limit of 16 megapixels and 8 bits per colour, so a small file cannot fill the memory, turned upright, stripped of every piece of metadata, such as where a photo was taken, made at most 4,000 pixels wide or high and kept as WebP. PDFs are kept as they came.
- Each environment keeps the files in a private S3 bucket of its own, encrypted, under a key that names the organisation and the claim. Its database holds a row for each file, and checks that the claim belongs to the same organisation. The file is stored first and its row second; when the database refuses the row, the file is removed again.
- Every download goes through the API, after the same checks as the list, so a document of another organisation is as unknown as one that does not exist. The answer is never cached, is sandboxed so it cannot run anything, and carries the type the API stored. Images open in the browser, PDFs are always downloaded. On a computer the files go to a folder next to the API instead of S3.
- The role of the API may put, read and delete files only under `organisations/` of its own environment's bucket. The bucket is removed with its files when the environment is destroyed, and stays with its database while staging is switched off.
- Every request to these routes is checked with Zod before anything else happens: the query of the list, the body of a new claim, a correction of its incident details, the note of a decision and the version it names, the owners of an assignment, a new condition, its change and its move, a new library entry and its change, a new note, and the ids in the address. The answers are never cached.
- Every error under `/api/v1` has one shape: `{ "error": { "code", "message", "field" } }`. The code is one of a short list, the message can be shown to a person, and `field` names the first input that was not valid.
- The web app has a page for the claims, with the status filter kept in the address and a button that loads the next page, a page for each claim, and a form to file one that shows each error of the API next to its input, and asks for the day, place and cause of the incident when the API records them. A claim page shows its facts in three groups: the incident, the policy with its cover, and the handling with its deadlines. A person whose role allows it corrects the incident details of an undecided claim in place; when someone else changed them first, the page loads the claim again and shows the newest values. The page of an undecided claim offers a note and the buttons to approve or reject it; a decided one shows who decided, when, and the note. Every claim page shows who filed it and who owns it, with who last changed the owner and when. The list has an owner column and an owner filter, and a stage column and a stage filter, all kept in the address; when the API did not apply a filter that was asked for, the list says so instead of showing every claim. A claim page shows its stage, and offers a button for each move the person's role allows from it. Its conditions section lists each condition with its status, owner and due date, marks one that is overdue, and offers the moves, the change of owner or due date and a form to add one that the person's role allows, while the claim is undecided. Under each condition, its evidence lists the linked documents with who linked each and when, and when each file was uploaded and its size, so files of one name are told apart; a person whose role allows it links another document of the claim, chosen from those not linked yet, which shows a document uploaded meanwhile on the page, and removes a link. When the API answers that it does not know the evidence, only these controls go and the list loads again. The form can start from the library: picking an entry fills in the fields, which stay editable; when the entry was turned off meanwhile, or the API does not know the library, everything typed stays and the condition can be added without its library link. While a blocking condition is open, the Approve button is off and says why. A claim page lets a handler or adjuster take a claim nobody owns, and a manager choose its owner; only one change of a claim runs at a time, and an answer that arrives after a newer one is never shown. The page of a claim lists its documents with a way to upload one more, and opens or saves each through the same helper as every other call, so an expired session is renewed on the way. Below them, its notes say they are for staff only and never shown to the customer; each note shows its number, and a correction names the number of the note it corrects; a person whose role allows it adds one, or a correction of an earlier one, which the form names, and the claim page keeps the draft while the claim and its notes load again, until the note is confirmed. When no answer confirms a note, the page says so and offers to reload the notes, and never sends it again by itself; while they load nothing can be added, and the draft goes only when the note is found among them. Below the notes, its history tells each change in one plain sentence, such as who took the claim or approved it, with how long ago and the exact moment in UTC, and loads older changes on request; it loads again after every change made on the page. A button beside it downloads the whole history as the API's CSV file, saved only when it arrived whole. The Condition library page lists the organisation's entries and lets a manager or admin add, edit and turn them off or on; the sidebar links to it for them. The My tasks page lists the person's open conditions, overdue claims, claims without an owner for managers, and claims in review that need someone who can decide them, with the overdue ones and those due today marked, filters with their counts kept in the address, and quick actions: marking a condition received and taking a claim in review, after which the list loads again; while it loads, or when it could not, nothing in it can be acted on. The sidebar links to the tasks and the claims when the person has an organisation, and shows the person's role under their name. The web app hides what the role does not allow, such as the button to file a claim, the upload or the decision, and on a person's own undecided claim says that someone else decides it. The API stays the guard either way.
- On a computer the API signs in through a stand-in for Cognito. It makes tokens of the same shape with a key made at the start, checks them the same way, and knows the same made-up people. It refuses to start on AWS.
- Each database has two users. The main one may change tables, and only the short-lived containers that run the migrations and fill the database sign in with it. The API has a user that reads every table, files and decides claims, writes their incident details, changes their owner and their stage, only along the moves the database allows, adds documents and the records of owner changes, adds conditions and changes only their status, note, owner and due date, adds links of documents to conditions and marks them removed, adds library entries and changes only their title, reason, kind, due days and whether they are active, adds notes and never changes one, column by column, and takes the next number of a new claim, owner change, condition, library entry or note. The database keeps the version of a library entry itself, and refuses a condition that names an entry of another organisation. The database refuses a move of a condition that is not allowed and every change of a condition after the decision. It keeps the count of a condition's links itself, and refuses a link to a document or condition of another claim, and any link or removal once the condition is cleared or waived or the claim is decided. It never deletes, cannot change a column the history does not follow, nor the version of the incident details, the deadlines, the policies or the organisations, and may only read the history and its events; the functions that write them belong to the main user, and the API's user cannot call them. The migration program sets these rights in one transaction, taking everything else away first, and checks the result on every release, so a wrong setup stops the release before the new API starts.
- No person and no file holds a database password. Secrets Manager keeps both, and RDS changes the one of the main user every week. The role of the API may read only the password of its own user, and asks for it whenever it opens a connection. It checks the certificate of the database server.
- Every request leaves one line in the logs, as JSON: the pattern of its route, its status, how long it took and an id. The answer carries the same id in `X-Request-Id`, so one request can be found again. Only a health check that went well leaves no line. The address, the query, the headers and the address of the visitor are never written, and of an error only its code.
- Each environment has a dashboard in CloudWatch, with the traffic, the response times, the container, the database, the newest errors and the slowest routes.
- Every part that costs money names its environment in a tag, the parts of a preview also their pull request. AWS splits the bill by these tags, and one command lists every environment with its age and its cost this month.
- The API has a reliability target: 99.5 of 100 requests are answered without a server error. The dashboard shows how close it is and how much of the allowed failures is used.
- Five alarms watch production: failures that use up the allowance too fast, no healthy container, slow answers, trouble with the database and a nearly full database disk. Each sends a mail when it starts. Staging has none, because it is replaced often.
- `/health` says whether the API is alive, and `/api/health/database` whether it reaches its database. Only the first one decides whether a container is replaced, because a new container would not repair a database.
- The staging API names its environment in every answer, so a test notices if the staging site ever reaches the wrong API. Staging asks search engines not to list it.
- A small CloudFront function redirects `www` and returns the React app for page addresses.
- HTTPS certificates come from AWS Certificate Manager, and Route 53 holds the domain's records.
- The Terraform state is in a private, versioned S3 bucket with locking, so two Terraform runs cannot change AWS at the same time.

## How a release works

The API and the web app are released separately. When a change to one of them reaches `main`, GitHub Actions releases that commit to staging, tests the staging site and waits. After an approval, exactly the tested commit goes to production.

```mermaid
flowchart TB
  commit([Git commit]) -->|merged to main| staging[Release to staging]
  staging --> tests{"Tests of the staging site pass?"}
  tests -->|no| stop[Production stays as it is]
  tests -->|yes| approval{"Approved on GitHub?"}
  approval -->|no| stop
  approval -->|yes| guard{"Contains the live commit?"}
  guard -->|no| stop
  guard -->|yes| production[Release to production]
```

The two parts of a release look the same in both environments, except that only staging builds and uploads the API image:

```mermaid
flowchart TB
  api([API]) -->|signed token| role[API role, short-lived access]
  role --> image["Docker image, built for staging"]
  image --> ecr[(ECR)]
  template["Template from Terraform"] --> version[New task definition]
  ecr --> version
  version --> migration["Migrations, in a container of their own"]
  migration -->|done| ecs[ECS service]
  migration -->|failed| back
  ecs --> check{"Healthy?"}
  check -->|yes| live[New version takes over]
  check -->|no| back[Previous version stays]
  rollback["Rollback by hand, production only"] -->|earlier version| ecs

  web([Web app]) -->|signed token| webrole[Web app role, short-lived access]
  webrole --> build["Vite build, names its commit"]
  build --> assets[Hashed assets]
  assets --> page["index.html, last"]
  page --> verify[Compared with the build through CloudFront]
```

- No AWS key is stored on GitHub. Each run gets a token signed by GitHub, and AWS exchanges it for access that ends within an hour. Each app has one role per environment. A role accepts only its own workflow of this repository, on `main`, in the job of its own environment.
- GitHub starts a production job only after the approval, and AWS gives the production roles only to such a job.
- Production starts the image that staging has tested. Its role cannot upload one.
- Older code never replaces newer code. Production, and staging for the API, refuse a commit that does not contain the live one, also when an approval comes late or an old run is started again. A release of the API to staging from a computer takes only the newest `main`, and the migration program refuses a database that ran a migration it does not know.
- Terraform keeps a template of the container's settings. A release copies it and fills in the image, so Terraform and the releases never compete over which version runs.
- The tables are described in TypeScript, and Drizzle writes a numbered SQL file for every change. A release runs the missing files with the new image, all in one transaction, before the new API starts. The old API still runs then, so a migration adds things and removes nothing that it reads. First staging, then production.
- API images are tagged with the commit and cannot be overwritten. ECS replaces the running version only once the new one is healthy, and goes back by itself if it is not.
- One command puts an earlier API version back live from its stored image, without a build. It picks the last version that worked from the history ECS keeps. After that, merges stop releasing the API to production until someone starts a release by hand, so the bad version cannot return by accident. The rollback has its own role, which can upload and register nothing.
- Assets have a hash in their name and are cached for a year. `index.html` is checked on every visit, so a new version shows up at once, and pages that are already open keep their older assets. A release can add assets but never replace one, and on production it replaces the page only if it is still the one it compared.

## How everything is built and destroyed

One command builds both environments from nothing, and one destroys them again, databases included.

```mermaid
flowchart LR
  up([Build]) --> databases[Networks and databases]
  databases --> versions[API image and its versions]
  versions --> services["Load balancers, containers, CloudFront, DNS"]
  services --> data["Tables and made-up data"]
  data --> web[Web app]
  web --> checks[Checks of both sites]
  checks --> down([Destroy])
```

- Three things outlive it, kept in a Terraform folder of their own: the state, the zone of the domain with its name servers, and the images of the API.
- The databases cannot be reached from outside. For a moment, one more container from the API's own image runs in the private network. The first time it makes the tables with the migrations, the second time it fills them, signed in as the main user, with the role of the migrations: insurance companies, a few made-up people in each of the first two companies, one of each role, who sign in and file their claims, the policies with their cover and the claims with their incident details and a stage that fits their status, most of them owned by a handler or adjuster of their company with the record of that assignment, a made-up starter library of ten conditions in each of the first two companies, one of them turned off, conditions on half of the claims of the first two companies copied from that library with statuses that fit each claim, made-up notes on a third of their claims with one correction in each company, and the history of each filing, each change of owner, each condition and its move, each note, each library entry, and the state of every claim. The same scripts work on the local database.

## What a pull request goes through

`main` changes only through a pull request, and only when three checks pass on GitHub.

```mermaid
flowchart TB
  pr([Pull request]) --> code["Code: lint, types, tests, build"]
  pr --> terraform["Terraform: format, validity, tests"]
  pr --> image["API image: build, start, health"]
  code --> gate{"All passed?"}
  terraform --> gate
  image --> gate
  gate -->|yes| merge[Can be merged]
  gate -->|no| blocked[Blocked]
```

- The three checks have no access to AWS. The Terraform tests run against a mocked provider.
- The API image is built and started on ARM, like the container on AWS. It first runs without a database. Then it runs its migrations twice on a real PostgreSQL, and has to reach it as the user that cannot change tables. Against the same database it checks the history: the upgrade while the old API keeps writing, exactly one row for every change, two for a decision, none for a refused one, and none the API's user can write by itself, each row with exactly one event and none for a change that was undone. It also checks the stages: the upgrade over a filled database, a decision of the old API, every allowed and refused move, by every role, and the list filtered by stage. And it checks the conditions: the upgrade over a filled database, an approval of the old API before and after its rights to the new table, every move by every role, and the approval guard when a condition and an approval meet, in both orders. And the condition library: the upgrade over a filled database, a condition of the old API before its rights to the new column, every role on its routes, two changes of one entry at once, and conditions copied from it that keep their values. And the evidence: the upgrade over a filled database, links and removals by every role, the move to received, the most links a condition holds, and a link that meets a clear or an approval.

## The preview of a pull request

Every pull request from this repository also gets an environment of its own, at an address such as `pr-25.preview.rainydayplatform.com`. It has its own API, web app and database with made-up data, so a change of the tables can be tried before it reaches staging. Closing the pull request removes all of it.

```mermaid
flowchart TB
  visitor([Visitor of pr-25]) --> cdn["CloudFront, one for all previews"]
  cdn -->|files| bucket[("S3, folder pr-25")]
  cdn -->|"/api/*"| balancer[Load balancer of staging]
  subgraph network ["Network of staging"]
    balancer -->|address of pr-25| preview[API of pr-25]
    balancer -->|address of staging| staging[API of staging]
    subgraph server ["Database server of staging"]
      previewData[("Database pr_25")]
      stagingData[(Database of staging)]
    end
    preview --> previewData
    staging --> stagingData
  end
```

- Terraform makes what all previews share and what stays. Pulumi, in TypeScript, makes what comes and goes with a pull request: the version of the API, its container and its way through the load balancer. Each preview is a Pulumi stack of its own.
- Every new commit updates the preview. While its API is stopped, short-lived containers make the database new, run the migrations of the branch and fill it. Then the API starts, the web app is uploaded and the tests of the site run.
- Previews have their own image store, so production can never start an image from one.
- They share the database users of staging, because all data there is made up. They have no sign-in, and their containers start and run with roles of their own: one cannot read the secret of staging's sign-in, the other reads only the password of the database user and has no access to the documents. Pull requests from forks get no preview and no access to AWS.
- The removal runs the scripts of `main`. A daily job removes the previews of closed pull requests that are still there. An address without a preview gives an error and never shows staging.

## Tech

- Web: React 19, Vite, Tailwind CSS v4
- API: Node 22, Express 5, Zod for checking requests, multer for uploads, sharp for cleaning images
- Database: PostgreSQL 18 on RDS, and in Docker for local development, with Drizzle for the tables and migrations
- Language: TypeScript in strict mode
- Infrastructure: Terraform, Pulumi for the previews, CloudFront, S3, Application Load Balancer, NAT gateway, ECS on Fargate (ARM), ECR, RDS, Secrets Manager, Route 53, Certificate Manager, Cognito, CloudWatch, SNS
- Sign-in: the app's own page, Cognito through the AWS SDK, tokens checked with aws-jwt-verify
- Logs: pino, as JSON lines in CloudWatch, with dashboards made by Terraform
- Linting: ESLint with typescript-eslint and the React hooks rules
- Checks and releases: GitHub Actions, signed in to AWS with OpenID Connect
- Tests: Vitest, Supertest, Node's test runner, Terraform and Pulumi tests without AWS
- Monorepo: pnpm workspaces, Turborepo

## Layout

```
apps/
  api/            Express server
  web/            React app
packages/
  eslint-config/  Lint rules for the whole repository
infra/            Terraform: production and staging, with network, APIs, databases, documents, sign-in, load balancer, sites, DNS, release roles
  preview/        Pulumi: the preview of a pull request
  scripts/        Scripts for releases and previews, and for building and destroying everything
  state/          Terraform: what stays, which is the state, the domain's zone and the image store
tests/            Checks of a running site, used on staging after each release and on every preview
```
