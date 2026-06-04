CREATE DATABASE IF NOT EXISTS science_kg
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_0900_ai_ci;

USE science_kg;

CREATE TABLE knowledge_node (
  node_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  level TINYINT UNSIGNED NOT NULL,
  parent_id BIGINT UNSIGNED NULL,
  code VARCHAR(128) NULL,
  canonical_name VARCHAR(512) NOT NULL,
  normalized_name VARCHAR(512) NOT NULL,
  description TEXT NULL,
  language CHAR(8) NOT NULL DEFAULT 'en',
  status ENUM('active', 'deprecated', 'merged') NOT NULL DEFAULT 'active',
  merged_into_node_id BIGINT UNSIGNED NULL,
  source_confidence DECIMAL(5,4) NOT NULL DEFAULT 0.5000,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (node_id),
  UNIQUE KEY uk_node_code (code),
  KEY idx_node_level_parent (level, parent_id),
  KEY idx_node_parent (parent_id),
  KEY idx_node_normalized_name (normalized_name),
  FULLTEXT KEY ft_node_text (canonical_name, description),
  CONSTRAINT fk_node_parent
    FOREIGN KEY (parent_id) REFERENCES knowledge_node(node_id),
  CONSTRAINT fk_node_merged_into
    FOREIGN KEY (merged_into_node_id) REFERENCES knowledge_node(node_id),
  CONSTRAINT chk_node_level CHECK (level BETWEEN 1 AND 4)
) ENGINE=InnoDB;

CREATE TABLE node_alias (
  alias_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  node_id BIGINT UNSIGNED NOT NULL,
  alias VARCHAR(512) NOT NULL,
  normalized_alias VARCHAR(512) NOT NULL,
  language CHAR(8) NOT NULL DEFAULT 'en',
  alias_type ENUM('synonym', 'abbreviation', 'translation', 'old_name', 'keyword') NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (alias_id),
  UNIQUE KEY uk_node_alias (node_id, normalized_alias, language),
  KEY idx_alias_lookup (normalized_alias),
  FULLTEXT KEY ft_alias (alias),
  CONSTRAINT fk_alias_node
    FOREIGN KEY (node_id) REFERENCES knowledge_node(node_id)
) ENGINE=InnoDB;

CREATE TABLE taxonomy_closure (
  ancestor_id BIGINT UNSIGNED NOT NULL,
  descendant_id BIGINT UNSIGNED NOT NULL,
  depth TINYINT UNSIGNED NOT NULL,
  PRIMARY KEY (ancestor_id, descendant_id),
  KEY idx_closure_descendant (descendant_id, ancestor_id),
  KEY idx_closure_ancestor_depth (ancestor_id, depth),
  CONSTRAINT fk_closure_ancestor
    FOREIGN KEY (ancestor_id) REFERENCES knowledge_node(node_id),
  CONSTRAINT fk_closure_descendant
    FOREIGN KEY (descendant_id) REFERENCES knowledge_node(node_id)
) ENGINE=InnoDB;

CREATE TABLE knowledge_relation (
  relation_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  from_node_id BIGINT UNSIGNED NOT NULL,
  to_node_id BIGINT UNSIGNED NOT NULL,
  relation_type ENUM(
    'is_a',
    'part_of',
    'requires',
    'enables',
    'applies_to',
    'similar_to',
    'contrasts_with',
    'frontier_of',
    'mentions'
  ) NOT NULL,
  weight DECIMAL(8,5) NOT NULL DEFAULT 1.00000,
  confidence DECIMAL(5,4) NOT NULL DEFAULT 0.5000,
  evidence_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (relation_id),
  UNIQUE KEY uk_relation_unique (from_node_id, to_node_id, relation_type),
  KEY idx_relation_from_type (from_node_id, relation_type, weight),
  KEY idx_relation_to_type (to_node_id, relation_type, weight),
  CONSTRAINT fk_relation_from
    FOREIGN KEY (from_node_id) REFERENCES knowledge_node(node_id),
  CONSTRAINT fk_relation_to
    FOREIGN KEY (to_node_id) REFERENCES knowledge_node(node_id)
) ENGINE=InnoDB;

CREATE TABLE source_document (
  document_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  source_type ENUM('paper', 'patent', 'grant', 'standard', 'book', 'dataset', 'webpage', 'clinical_trial', 'other') NOT NULL,
  external_id VARCHAR(255) NULL,
  title TEXT NOT NULL,
  abstract MEDIUMTEXT NULL,
  venue VARCHAR(512) NULL,
  publisher VARCHAR(255) NULL,
  doi VARCHAR(255) NULL,
  url VARCHAR(1024) NULL,
  published_date DATE NULL,
  published_year SMALLINT UNSIGNED NULL,
  citation_count INT UNSIGNED NULL,
  language CHAR(8) NOT NULL DEFAULT 'en',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (document_id),
  UNIQUE KEY uk_source_external (source_type, external_id),
  KEY idx_source_type_year (source_type, published_year),
  KEY idx_source_doi (doi),
  FULLTEXT KEY ft_source_text (title, abstract)
) ENGINE=InnoDB;

CREATE TABLE node_evidence (
  node_id BIGINT UNSIGNED NOT NULL,
  document_id BIGINT UNSIGNED NOT NULL,
  evidence_type ENUM('definition', 'mention', 'classification', 'frontier_signal', 'application', 'dependency') NOT NULL,
  relevance_score DECIMAL(8,5) NOT NULL DEFAULT 1.00000,
  extracted_text VARCHAR(2000) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (node_id, document_id, evidence_type),
  KEY idx_evidence_document (document_id, relevance_score),
  KEY idx_evidence_node_type (node_id, evidence_type, relevance_score),
  CONSTRAINT fk_evidence_node
    FOREIGN KEY (node_id) REFERENCES knowledge_node(node_id),
  CONSTRAINT fk_evidence_document
    FOREIGN KEY (document_id) REFERENCES source_document(document_id)
) ENGINE=InnoDB;

CREATE TABLE frontier_metric_snapshot (
  snapshot_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  node_id BIGINT UNSIGNED NOT NULL,
  snapshot_date DATE NOT NULL,
  paper_count_12m INT UNSIGNED NOT NULL DEFAULT 0,
  paper_growth_12m DECIMAL(10,5) NULL,
  citation_velocity DECIMAL(18,5) NULL,
  top_venue_count_12m INT UNSIGNED NOT NULL DEFAULT 0,
  patent_count_24m INT UNSIGNED NOT NULL DEFAULT 0,
  patent_growth_24m DECIMAL(10,5) NULL,
  grant_count_24m INT UNSIGNED NOT NULL DEFAULT 0,
  grant_growth_24m DECIMAL(10,5) NULL,
  industry_signal_score DECIMAL(8,5) NOT NULL DEFAULT 0,
  cross_discipline_score DECIMAL(8,5) NOT NULL DEFAULT 0,
  frontier_score DECIMAL(8,5) NOT NULL DEFAULT 0,
  frontier_label ENUM('frontier', 'rising', 'mature', 'classic', 'unknown') NOT NULL DEFAULT 'unknown',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (snapshot_id),
  UNIQUE KEY uk_frontier_node_date (node_id, snapshot_date),
  KEY idx_frontier_date_score (snapshot_date, frontier_score),
  KEY idx_frontier_label (frontier_label, snapshot_date),
  CONSTRAINT fk_frontier_node
    FOREIGN KEY (node_id) REFERENCES knowledge_node(node_id)
) ENGINE=InnoDB;

CREATE TABLE node_level_stat_snapshot (
  snapshot_date DATE NOT NULL,
  level TINYINT UNSIGNED NOT NULL,
  total_nodes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  active_nodes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  deprecated_nodes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  merged_nodes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  frontier_nodes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  rising_nodes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  mature_nodes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  classic_nodes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (snapshot_date, level),
  CONSTRAINT chk_stat_level CHECK (level BETWEEN 1 AND 4)
) ENGINE=InnoDB;

CREATE TABLE taxonomy_stat_snapshot (
  snapshot_date DATE NOT NULL,
  ancestor_id BIGINT UNSIGNED NOT NULL,
  descendant_level TINYINT UNSIGNED NOT NULL,
  descendant_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  frontier_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  rising_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  avg_frontier_score DECIMAL(8,5) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (snapshot_date, ancestor_id, descendant_level),
  KEY idx_taxonomy_stat_level_count (snapshot_date, descendant_level, descendant_count),
  CONSTRAINT fk_taxonomy_stat_ancestor
    FOREIGN KEY (ancestor_id) REFERENCES knowledge_node(node_id),
  CONSTRAINT chk_taxonomy_stat_level CHECK (descendant_level BETWEEN 1 AND 4)
) ENGINE=InnoDB;

CREATE TABLE idea_job (
  job_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NULL,
  idea_text TEXT NOT NULL,
  language CHAR(8) NOT NULL DEFAULT 'zh',
  status ENUM('queued', 'running', 'succeeded', 'failed') NOT NULL DEFAULT 'queued',
  error_message TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at TIMESTAMP NULL,
  finished_at TIMESTAMP NULL,
  PRIMARY KEY (job_id),
  KEY idx_idea_user_created (user_id, created_at),
  KEY idx_idea_status_created (status, created_at),
  FULLTEXT KEY ft_idea_text (idea_text)
) ENGINE=InnoDB;

CREATE TABLE idea_graph_node (
  job_id BIGINT UNSIGNED NOT NULL,
  node_id BIGINT UNSIGNED NOT NULL,
  parent_result_node_id BIGINT UNSIGNED NULL,
  depth TINYINT UNSIGNED NOT NULL,
  role ENUM('root', 'required', 'prerequisite', 'frontier', 'application', 'related') NOT NULL,
  relevance_score DECIMAL(8,5) NOT NULL DEFAULT 1.00000,
  frontier_score DECIMAL(8,5) NULL,
  explanation VARCHAR(2000) NULL,
  display_order INT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (job_id, node_id, role),
  KEY idx_idea_graph_depth (job_id, depth, display_order),
  KEY idx_idea_graph_node (node_id),
  CONSTRAINT fk_idea_graph_job
    FOREIGN KEY (job_id) REFERENCES idea_job(job_id),
  CONSTRAINT fk_idea_graph_node
    FOREIGN KEY (node_id) REFERENCES knowledge_node(node_id),
  CONSTRAINT fk_idea_graph_parent
    FOREIGN KEY (parent_result_node_id) REFERENCES knowledge_node(node_id)
) ENGINE=InnoDB;

CREATE TABLE idea_graph_edge (
  edge_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  job_id BIGINT UNSIGNED NOT NULL,
  from_node_id BIGINT UNSIGNED NOT NULL,
  to_node_id BIGINT UNSIGNED NOT NULL,
  relation_type ENUM('tree_parent', 'requires', 'enables', 'applies_to', 'related', 'frontier_signal') NOT NULL,
  weight DECIMAL(8,5) NOT NULL DEFAULT 1.00000,
  explanation VARCHAR(2000) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (edge_id),
  UNIQUE KEY uk_idea_edge (job_id, from_node_id, to_node_id, relation_type),
  KEY idx_idea_edge_from (job_id, from_node_id),
  KEY idx_idea_edge_to (job_id, to_node_id),
  CONSTRAINT fk_idea_edge_job
    FOREIGN KEY (job_id) REFERENCES idea_job(job_id),
  CONSTRAINT fk_idea_edge_from
    FOREIGN KEY (from_node_id) REFERENCES knowledge_node(node_id),
  CONSTRAINT fk_idea_edge_to
    FOREIGN KEY (to_node_id) REFERENCES knowledge_node(node_id)
) ENGINE=InnoDB;

CREATE TABLE node_embedding (
  node_id BIGINT UNSIGNED NOT NULL,
  embedding_model VARCHAR(128) NOT NULL,
  dimensions SMALLINT UNSIGNED NOT NULL,
  embedding BLOB NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (node_id, embedding_model),
  CONSTRAINT fk_embedding_node
    FOREIGN KEY (node_id) REFERENCES knowledge_node(node_id)
) ENGINE=InnoDB;
