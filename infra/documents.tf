# The files people upload to claims. One private bucket for each database, so the files of staging stay as long as its
# data, also while staging is switched off. Only the API reads and writes them; every download goes through it.

resource "aws_s3_bucket" "documents" {
  for_each = local.databases

  tags = local.environment_tags[each.key]

  bucket_prefix = "rainy-day-documents-${each.key}-"
  # All files are made-up uploads, so "pnpm aws:down" may remove the bucket with them.
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "documents" {
  for_each = local.databases

  bucket                  = aws_s3_bucket.documents[each.key].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# The bucket owns every file, and access lists play no part.
resource "aws_s3_bucket_ownership_controls" "documents" {
  for_each = local.databases

  bucket = aws_s3_bucket.documents[each.key].id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "documents" {
  for_each = local.databases

  bucket = aws_s3_bucket.documents[each.key].id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# The API keeps, reads and removes files under organisations/ of its own environment's bucket, and nothing else. It
# removes one only when the database refused the file's row.
resource "aws_iam_role_policy" "api_documents" {
  for_each = local.environments

  name = "keep-documents"
  role = aws_iam_role.api[each.key].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["s3:DeleteObject", "s3:GetObject", "s3:PutObject"]
      Resource = "${aws_s3_bucket.documents[each.key].arn}/organisations/*"
    }]
  })
}

locals {
  # Only for the API of the environment itself. The previews share its container without this, and have no documents.
  api_documents_settings = { for name in keys(local.environments) : name => [
    { name = "DOCUMENTS_BUCKET", value = aws_s3_bucket.documents[name].bucket },
  ] }
}
