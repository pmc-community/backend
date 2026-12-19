GDrive resources can be accessed using a service account (A) or OAuth2 (B).

# Both A or B:
Enable the Drive API (both paths):
- Open console.cloud.google.com and select or create a project.
- Go to APIs & Services → Library, search for Google Drive API, and click Enable.

# A: Service Account (simplest, for servers) - recommended
- Go to IAM & Admin → Service Accounts → Create service account. No project roles are needed.
- Open the account, go to Keys → Add key → Create new key → JSON, and download the file.
- Put the file on your server at /secrets/service-account.json (or wherever GOOGLE_APPLICATION_CREDENTIALS points).
- Share your Drive content with the service account. Copy its client_email (name@project.iam.gserviceaccount.com) from the JSON, then in Drive share the folder or files with it as Viewer. A service account has its own empty Drive, so without this step list() returns nothing.

# B: OAuth refresh token (to act as your own user account)
- Google Auth Platform (or APIs & Services) → OAuth consent screen: configure the app. Choose Internal if you're on Workspace, otherwise External.
- Under Data access / Scopes, add https://www.googleapis.com/auth/drive.readonly. It must match the SCOPE in your code.
- If the app is External, add yourself under Test users.
- Go to Credentials → Create credentials → OAuth client ID.
 - For the easiest route, choose Web application and add https://developers.google.com/oauthplayground as an authorized redirect URI.
 - Copy the Client ID and Client secret.
- Get the refresh token at OAuth Playground:
 - Click the gear icon, check Use your own OAuth credentials, and paste the client ID and secret.
 - In Step 1, enter the scope https://www.googleapis.com/auth/drive.readonly and authorize.
 - In Step 2, click Exchange authorization code for tokens and copy the refresh token.

 # Test
 - ./test.inspect.sh
- Go to `Resources` tab and load resources, you should see the GDrive files there. 