const path = require("path");

require("dotenv").config({
  path: path.join(__dirname, ".env"),
});

const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const multer = require("multer");
const fs = require("fs");

const {
  S3Client,
  PutObjectCommand,
  CopyObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");

const app = express();

app.use(cors());
app.use(express.json());

// =====================================================
// CONFIGURATION
// =====================================================

const PORT = process.env.PORT || 5050;
const JWT_SECRET = process.env.JWT_SECRET || "dev_secret_change_me";

// AWS configuration
const AWS_REGION = process.env.AWS_REGION;
const REPLICA_REGION = process.env.REPLICA_REGION || AWS_REGION;

const SOURCE_BUCKET = process.env.SOURCE_BUCKET;
const REPLICA_BUCKET = process.env.REPLICA_BUCKET;

const AWS_ACCESS_KEY_ID = process.env.AWS_ACCESS_KEY_ID;
const AWS_SECRET_ACCESS_KEY = process.env.AWS_SECRET_ACCESS_KEY;

// Check required AWS configuration
if (!AWS_REGION) {
  console.error("ERROR: AWS_REGION is missing in backend/.env");
}

if (!SOURCE_BUCKET) {
  console.error("ERROR: SOURCE_BUCKET is missing in backend/.env");
}

if (!REPLICA_BUCKET) {
  console.error("ERROR: REPLICA_BUCKET is missing in backend/.env");
}

if (!AWS_ACCESS_KEY_ID) {
  console.error("ERROR: AWS_ACCESS_KEY_ID is missing in backend/.env");
}

if (!AWS_SECRET_ACCESS_KEY) {
  console.error("ERROR: AWS_SECRET_ACCESS_KEY is missing in backend/.env");
}

// =====================================================
// JSON DATABASE
// =====================================================

const USERS_FILE = path.join(__dirname, "users.json");
const UPLOADS_FILE = path.join(__dirname, "uploads.json");

function readJson(file) {
  if (!fs.existsSync(file)) {
    return [];
  }

  const raw = fs.readFileSync(file, "utf-8").trim();

  if (!raw) {
    return [];
  }

  return JSON.parse(raw);
}

function writeJson(file, data) {
  fs.writeFileSync(
    file,
    JSON.stringify(data, null, 2),
    "utf-8"
  );
}

// =====================================================
// AWS S3 CLIENTS
// =====================================================

// Client for SOURCE bucket
const s3 = new S3Client({
  region: AWS_REGION,
  credentials: {
    accessKeyId: AWS_ACCESS_KEY_ID,
    secretAccessKey: AWS_SECRET_ACCESS_KEY,
  },
});

// Client for REPLICA bucket
const s3Replica = new S3Client({
  region: REPLICA_REGION,
  credentials: {
    accessKeyId: AWS_ACCESS_KEY_ID,
    secretAccessKey: AWS_SECRET_ACCESS_KEY,
  },
});

// =====================================================
// MULTER
// =====================================================

// Files are stored temporarily in memory before being
// uploaded directly to S3.
const upload = multer({
  storage: multer.memoryStorage(),

  limits: {
    fileSize: 50 * 1024 * 1024, // 50 MB
  },
});

// =====================================================
// AUTHENTICATION
// =====================================================

function authenticateToken(req, res, next) {
  const header = req.headers["authorization"];

  if (!header) {
    return res.status(401).json({
      message: "No authorization header provided",
    });
  }

  const token = header.split(" ")[1];

  if (!token) {
    return res.status(401).json({
      message: "No token provided",
    });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({
        message: "Invalid or expired token",
      });
    }

    req.user = user;
    next();
  });
}

// =====================================================
// TEST ROUTE
// =====================================================

app.get("/", (req, res) => {
  res.json({
    message: "S3 Replication Web App backend is running",
    sourceBucket: SOURCE_BUCKET,
    replicaBucket: REPLICA_BUCKET,
    sourceRegion: AWS_REGION,
    replicaRegion: REPLICA_REGION,
  });
});

// =====================================================
// REGISTER
// =====================================================

app.post("/api/register", async (req, res) => {
  try {
    const {
      username,
      email,
      password,
    } = req.body;

    if (!username || !email || !password) {
      return res.status(400).json({
        message: "All fields are required",
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        message: "Password must be at least 6 characters",
      });
    }

    const users = readJson(USERS_FILE);

    const exists = users.find(
      (u) =>
        u.username === username ||
        u.email === email
    );

    if (exists) {
      return res.status(409).json({
        message: "Username or email already registered",
      });
    }

    const hashedPassword = await bcrypt.hash(
      password,
      10
    );

    const newUser = {
      id: Date.now().toString(),
      username,
      email,
      password: hashedPassword,
      createdAt: new Date().toISOString(),
    };

    users.push(newUser);

    writeJson(USERS_FILE, users);

    res.status(201).json({
      message: "Registered successfully. Please log in.",
    });

  } catch (err) {
    console.error("Registration error:", err);

    res.status(500).json({
      message: "Server error during registration",
    });
  }
});

// =====================================================
// LOGIN
// =====================================================

app.post("/api/login", async (req, res) => {
  try {
    const {
      username,
      password,
    } = req.body;

    if (!username || !password) {
      return res.status(400).json({
        message: "Username and password are required",
      });
    }

    const users = readJson(USERS_FILE);

    const user = users.find(
      (u) =>
        u.username === username ||
        u.email === username
    );

    if (!user) {
      return res.status(401).json({
        message: "Invalid credentials",
      });
    }

    const match = await bcrypt.compare(
      password,
      user.password
    );

    if (!match) {
      return res.status(401).json({
        message: "Invalid credentials",
      });
    }

    const token = jwt.sign(
      {
        id: user.id,
        username: user.username,
      },
      JWT_SECRET,
      {
        expiresIn: "2h",
      }
    );

    res.json({
      token,
      username: user.username,
    });

  } catch (err) {
    console.error("Login error:", err);

    res.status(500).json({
      message: "Server error during login",
    });
  }
});

// =====================================================
// UPLOAD + REPLICATION
// =====================================================

app.post(
  "/api/upload",
  authenticateToken,
  upload.single("file"),
  async (req, res) => {

    try {

      // -------------------------------------------------
      // Check file
      // -------------------------------------------------

      if (!req.file) {
        return res.status(400).json({
          message: "No file selected",
        });
      }

      // -------------------------------------------------
      // Check AWS configuration
      // -------------------------------------------------

      if (!SOURCE_BUCKET) {
        return res.status(500).json({
          message: "SOURCE_BUCKET is not configured",
        });
      }

      if (!REPLICA_BUCKET) {
        return res.status(500).json({
          message: "REPLICA_BUCKET is not configured",
        });
      }

      if (!AWS_REGION) {
        return res.status(500).json({
          message: "AWS_REGION is not configured",
        });
      }

      // -------------------------------------------------
      // Create S3 object key
      // -------------------------------------------------
      // If the browser sent a relativePath (used for folder
      // uploads, e.g. "photos/trip/beach.jpg"), we keep that
      // folder structure inside the S3 key. Otherwise we just
      // use the plain file name.

      const safeFileName = path.basename(
        req.file.originalname
      );

      const rawRelativePath =
        (req.body && req.body.relativePath) || "";

      // Strip any leading slashes / ".." segments so a client
      // can't write outside the user's own prefix.
      const cleanRelativePath = rawRelativePath
        .split("/")
        .map((part) => part.trim())
        .filter((part) => part && part !== "." && part !== "..")
        .join("/");

      const keyFileName = cleanRelativePath || safeFileName;

      const key =
        `${req.user.username}/` +
        `${Date.now()}-` +
        `${keyFileName}`;

      console.log("----------------------------------");
      console.log("Starting upload");
      console.log("User:", req.user.username);
      console.log("File:", req.file.originalname);
      console.log("Size:", req.file.size);
      console.log("Source bucket:", SOURCE_BUCKET);
      console.log("Source region:", AWS_REGION);
      console.log("Replica bucket:", REPLICA_BUCKET);
      console.log("Replica region:", REPLICA_REGION);
      console.log("Key:", key);
      console.log("----------------------------------");

      // =================================================
      // STEP 1: UPLOAD TO SOURCE BUCKET
      // =================================================

      console.log("Uploading to source bucket...");

      await s3.send(
        new PutObjectCommand({
          Bucket: SOURCE_BUCKET,
          Key: key,
          Body: req.file.buffer,
          ContentType: req.file.mimetype,
        })
      );

      console.log(
        "Source upload successful."
      );

      // =================================================
      // STEP 2: COPY TO REPLICA BUCKET
      // =================================================

      console.log(
        "Copying file to replica bucket..."
      );

      // IMPORTANT:
      // We use s3Replica here because the replica
      // bucket can be in a different AWS region.

      await s3Replica.send(
        new CopyObjectCommand({
          Bucket: REPLICA_BUCKET,

          // Source bucket + object key
          // URL encode the complete source path.
          CopySource:
            `${SOURCE_BUCKET}/${encodeURIComponent(key)}`,

          Key: key,
        })
      );

      console.log(
        "Replica copy successful."
      );

      // =================================================
      // STEP 3: SAVE UPLOAD HISTORY
      // =================================================

      const uploads = readJson(
        UPLOADS_FILE
      );

      const record = {
        id: Date.now().toString(),

        username:
          req.user.username,

        fileName:
          cleanRelativePath || req.file.originalname,

        key,

        size:
          req.file.size,

        sourceBucket:
          SOURCE_BUCKET,

        replicaBucket:
          REPLICA_BUCKET,

        sourceRegion:
          AWS_REGION,

        replicaRegion:
          REPLICA_REGION,

        uploadedAt:
          new Date().toISOString(),

        // -----------------------------------------
        // Status tracking (used by the delete log)
        // -----------------------------------------
        // status is "active" until the file is removed,
        // either through the app's Delete button or by
        // someone deleting it straight from the S3 bucket.
        status: "active",
        deletedAt: null,
        deletedBy: null, // "user" (deleted via app) or "external" (deleted directly in S3)
      };

      uploads.push(record);

      writeJson(
        UPLOADS_FILE,
        uploads
      );

      // =================================================
      // SUCCESS RESPONSE
      // =================================================

      res.json({
        message:
          "Uploaded and replicated successfully",

        file: record,
      });

    } catch (err) {

      console.error(
        "UPLOAD/REPLICATION ERROR:"
      );

      console.error(err);

      res.status(500).json({
        message:
          "Upload/replication failed",

        error:
          err.message,

        code:
          err.Code || err.name || null,
      });
    }
  }
);

// =====================================================
// UPLOAD HISTORY
// =====================================================

app.get(
  "/api/uploads",
  authenticateToken,
  (req, res) => {

    try {

      const uploads =
        readJson(UPLOADS_FILE);

      const mine =
        uploads.filter(
          (u) =>
            u.username ===
            req.user.username
        );

      res.json(
        mine.reverse()
      );

    } catch (err) {

      console.error(
        "Upload history error:",
        err
      );

      res.status(500).json({
        message:
          "Could not load upload history",
      });
    }
  }
);

// =====================================================
// DOWNLOAD (temporary signed link)
// =====================================================

app.get(
  "/api/download/:id",
  authenticateToken,
  async (req, res) => {

    try {

      const uploads = readJson(UPLOADS_FILE);

      const record = uploads.find(
        (u) =>
          u.id === req.params.id &&
          u.username === req.user.username
      );

      if (!record) {
        return res.status(404).json({
          message: "File not found",
        });
      }

      // Generate the link from the replica bucket.
      // Change s3Replica -> s3 and record.replicaBucket -> record.sourceBucket
      // if you'd rather download from the source bucket instead.
      const command = new GetObjectCommand({
        Bucket: record.replicaBucket,
        Key: record.key,
      });

      const url = await getSignedUrl(s3Replica, command, {
        expiresIn: 300, // link valid for 5 minutes
      });

      res.json({ url });

    } catch (err) {

      console.error("Download link error:", err);

      res.status(500).json({
        message: "Could not generate download link",
        error: err.message,
      });
    }
  }
);

// =====================================================
// DELETE (removes from both buckets + updates the log)
// =====================================================

app.delete(
  "/api/delete/:id",
  authenticateToken,
  async (req, res) => {

    try {

      const uploads = readJson(UPLOADS_FILE);

      const index = uploads.findIndex(
        (u) =>
          u.id === req.params.id &&
          u.username === req.user.username
      );

      if (index === -1) {
        return res.status(404).json({
          message: "File not found",
        });
      }

      const record = uploads[index];

      if (record.status === "deleted") {
        return res.status(400).json({
          message: "File is already deleted",
        });
      }

      console.log("Deleting from source bucket:", record.key);

      // Delete from the source bucket. Best-effort: if the object is
      // already gone (e.g. someone removed it from the AWS console),
      // S3 just returns success anyway, so this never blocks the log update.
      await s3.send(
        new DeleteObjectCommand({
          Bucket: record.sourceBucket,
          Key: record.key,
        })
      );

      console.log("Deleting from replica bucket:", record.key);

      await s3Replica.send(
        new DeleteObjectCommand({
          Bucket: record.replicaBucket,
          Key: record.key,
        })
      );

      // Update the log entry instead of removing it, so the user
      // can still see that the file existed and when it was deleted.
      record.status = "deleted";
      record.deletedAt = new Date().toISOString();
      record.deletedBy = "user";

      uploads[index] = record;
      writeJson(UPLOADS_FILE, uploads);

      res.json({
        message: "File deleted from both buckets",
        file: record,
      });

    } catch (err) {

      console.error("Delete error:", err);

      res.status(500).json({
        message: "Could not delete file",
        error: err.message,
      });
    }
  }
);

// =====================================================
// AUTO-SYNC: detect files deleted directly from S3
// =====================================================
// This runs on a timer in the background. For every upload that our
// own log still thinks is "active", it asks S3 (HeadObject) whether
// the file is really still there. If a teacher/admin/you deletes a
// file straight from the AWS console (not through this app), the
// object disappears from the bucket but our uploads.json wouldn't
// know unless we check — so this loop is what makes the log
// "auto-update" for that case too.

const SYNC_INTERVAL_MS = 20 * 1000; // check every 20 seconds

async function objectExists(client, bucket, key) {
  try {
    await client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: key })
    );
    return true;
  } catch (err) {
    if (
      err.name === "NotFound" ||
      err.$metadata?.httpStatusCode === 404
    ) {
      return false;
    }
    // Some other error (network, permissions, etc.) — don't
    // assume deletion, just skip this file for this round.
    console.error("Head check failed for", key, err.message);
    return null;
  }
}

async function syncDeletedFiles() {
  if (!SOURCE_BUCKET || !REPLICA_BUCKET) return;

  const uploads = readJson(UPLOADS_FILE);
  let changed = false;

  for (const record of uploads) {
    if (record.status === "deleted") continue;

    const existsInSource = await objectExists(
      s3,
      record.sourceBucket,
      record.key
    );

    if (existsInSource === false) {
      record.status = "deleted";
      record.deletedAt = new Date().toISOString();
      record.deletedBy = "external";
      changed = true;

      console.log(
        `Detected external deletion: ${record.key} ` +
        `(no longer in ${record.sourceBucket})`
      );
    }
  }

  if (changed) {
    writeJson(UPLOADS_FILE, uploads);
  }
}

setInterval(syncDeletedFiles, SYNC_INTERVAL_MS);
syncDeletedFiles(); // also run once at startup

// =====================================================
// START SERVER
// =====================================================

app.listen(PORT, () => {

  console.log("");
  console.log(
    "======================================"
  );

  console.log(
    "S3 Replication Web App"
  );

  console.log(
    "======================================"
  );

  console.log(
    `Server running on http://localhost:${PORT}`
  );

  console.log(
    `Source bucket: ${SOURCE_BUCKET}`
  );

  console.log(
    `Source region: ${AWS_REGION}`
  );

  console.log(
    `Replica bucket: ${REPLICA_BUCKET}`
  );

  console.log(
    `Replica region: ${REPLICA_REGION}`
  );

  console.log(
    "======================================"
  );
});