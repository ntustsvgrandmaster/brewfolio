CREATE TABLE IF NOT EXISTS users (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  display_name VARCHAR(100) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('admin','user') NOT NULL DEFAULT 'user',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- A disabled reserved row serializes first-admin setup without a public signup route.
INSERT INTO users (id, username, display_name, password_hash, role, active)
SELECT 1, '__bootstrap__', '管理員', '!', 'admin', FALSE
WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = 1);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  user_id INT NOT NULL,
  csrf_token CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_sessions_user (user_id),
  KEY idx_sessions_expiry (expires_at),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS auth_login_attempts (
  bucket CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  attempts INT NOT NULL DEFAULT 1,
  resets_at DATETIME NOT NULL,
  KEY idx_login_expiry (resets_at)
) ENGINE=InnoDB;

-- Separate dependent changes for TiDB. A new column must exist before its key/FK is validated.
ALTER TABLE myBeans ADD COLUMN owner_id INT DEFAULT NULL;
ALTER TABLE myBeans ADD KEY idx_beans_owner (owner_id, id);
ALTER TABLE myBeans ADD CONSTRAINT fk_beans_owner FOREIGN KEY (owner_id) REFERENCES users(id);
ALTER TABLE drippers ADD COLUMN owner_id INT DEFAULT NULL;
ALTER TABLE drippers ADD KEY idx_drippers_owner (owner_id, id);
ALTER TABLE drippers ADD CONSTRAINT fk_drippers_owner FOREIGN KEY (owner_id) REFERENCES users(id);
ALTER TABLE brews ADD COLUMN owner_id INT DEFAULT NULL;
ALTER TABLE brews ADD KEY idx_brews_owner (owner_id, brewed_at, id);
ALTER TABLE brews ADD CONSTRAINT fk_brews_owner FOREIGN KEY (owner_id) REFERENCES users(id);
