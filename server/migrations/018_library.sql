CREATE TABLE IF NOT EXISTS library_books (
  id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
  isbn CHAR(13) CHARACTER SET ascii NOT NULL,
  title VARCHAR(255) NOT NULL,
  cover TEXT NOT NULL,
  UNIQUE KEY library_books_isbn (isbn),
  KEY library_books_title (title)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS library_loans (
  id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
  book_id CHAR(36) CHARACTER SET ascii NOT NULL,
  student_id VARCHAR(32) NOT NULL,
  student_name VARCHAR(100) NOT NULL,
  borrowed_by VARCHAR(32) NOT NULL,
  borrowed_by_name VARCHAR(100) NOT NULL,
  borrowed_at DATETIME(3) NOT NULL,
  returned_by VARCHAR(32) NULL,
  returned_by_name VARCHAR(100) NULL,
  returned_at DATETIME(3) NULL,
  KEY library_loans_book_status (book_id, returned_at, borrowed_at),
  KEY library_loans_status (returned_at, borrowed_at),
  CONSTRAINT library_loans_book_fk FOREIGN KEY (book_id) REFERENCES library_books (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
