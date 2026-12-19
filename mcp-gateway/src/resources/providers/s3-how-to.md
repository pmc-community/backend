# 1. aws CLI (recommended)
Check if aws CLI is installed on your machine. If not, install it.

# 2. Create S3 bucket
- Use AWS console (or aws CLI) and create an S3 bucket. We will name it `mcp-gateway-resource` but you may choose any name.
- Create a folder named `public` inside the bucket because we will use `mcp-gateway-resource/public/` in furher configurstions. If you want to share the whole bucket, then you may skip creating the folder, but you must adapt the configurations.

# 3. Create a policy

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::mcp-gateway-resource",
      "Condition": { "StringLike": { "s3:prefix": "public/*" } }
    },
    {
      "Effect": "Allow",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::mcp-gateway-resource/public/*"
    }
  ]
}
```
# 4. Create a user
- Use AWS console (IAM) (or aws CLI) and create a user. We will name it `mcp-s3-reader `. Assign the previous policy to the user.
- Click on `Security credentials` tab for the user in IAM and create an `access key` for the user, save AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY information.

# 5. Create a profile for the user
- We will name the profile `mcp-s3`, but you can give whatever name you want. Pay attention to the places wher it is used, so you could use your profile given name.
- aws configure --profile mcp-s3
- You will be asked to input AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and the bucket AWS region.

# 6. Check S3 profile
- Upload some files into mcp-gateway-resource/public/
- aws s3 ls s3://mcp-gateway-resource/public/ --profile mcp-s3
- Should return the list of objects in mcp-gateway-resource bucket, public folder

# 7. Configure .env

S3_BUCKETS=mcp-gateway-resource/public/
AWS_REGION=eu-west-2
AWS_PROFILE=mcp-s3

# 8. Start and test mcp server

- npm run dev or npm run start
- ./test.inspect.sh
- Go to `Resources` tab and load resources, you should see the S3 bucket files there. 