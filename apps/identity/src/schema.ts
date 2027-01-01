import type { DatabaseSync } from 'node:sqlite'

export const schemas = {
  installDirectory: `CREATE TABLE iam_org(org TEXT PRIMARY KEY, enabled INTEGER NOT NULL,revision INTEGER NOT NULL) STRICT;
  CREATE TABLE iam_source(org TEXT NOT NULL REFERENCES iam_org(org),source TEXT NOT NULL,issuer TEXT NOT NULL,
    purpose TEXT NOT NULL,definition TEXT NOT NULL,PRIMARY KEY(org,source),UNIQUE(org,purpose)) STRICT;
  CREATE TABLE iam_subject(org TEXT NOT NULL,subject TEXT NOT NULL,source TEXT NOT NULL,kind TEXT NOT NULL,
    external TEXT NOT NULL,PRIMARY KEY(org,subject),UNIQUE(org,source,kind,external),
    FOREIGN KEY(org,source) REFERENCES iam_source(org,source)) STRICT;
  CREATE TABLE iam_edge(org TEXT NOT NULL,member TEXT NOT NULL,parent TEXT NOT NULL,revision INTEGER NOT NULL,
    PRIMARY KEY(org,member,parent),FOREIGN KEY(org,member) REFERENCES iam_subject(org,subject),
    FOREIGN KEY(org,parent) REFERENCES iam_subject(org,subject),CHECK(member<>parent)) STRICT;
  CREATE TABLE iam_app(org TEXT NOT NULL REFERENCES iam_org(org),app TEXT NOT NULL REFERENCES registrations(client),
    version INTEGER NOT NULL,audience TEXT NOT NULL,PRIMARY KEY(org,app),UNIQUE(org,app,version)) STRICT;
  CREATE TABLE iam_action(org TEXT NOT NULL,app TEXT NOT NULL,version INTEGER NOT NULL,action TEXT NOT NULL,
    digest TEXT NOT NULL,PRIMARY KEY(org,app,version,action),FOREIGN KEY(org,app,version) REFERENCES iam_app(org,app,version)) STRICT;
  CREATE TABLE iam_role(org TEXT NOT NULL,app TEXT NOT NULL,role TEXT NOT NULL,revision INTEGER NOT NULL,
    PRIMARY KEY(org,app,role),FOREIGN KEY(org,app) REFERENCES iam_app(org,app)) STRICT;
  CREATE TABLE iam_role_action(org TEXT NOT NULL,app TEXT NOT NULL,role TEXT NOT NULL,version INTEGER NOT NULL,
    action TEXT NOT NULL,effect TEXT NOT NULL CHECK(effect IN('allow','deny')),PRIMARY KEY(org,app,role,version,action),
    FOREIGN KEY(org,app,role) REFERENCES iam_role(org,app,role),
    FOREIGN KEY(org,app,version,action) REFERENCES iam_action(org,app,version,action)) STRICT;
  CREATE TABLE iam_assignment(org TEXT NOT NULL,app TEXT NOT NULL,grant_id TEXT NOT NULL,subject TEXT NOT NULL,
    role TEXT NOT NULL,starts INTEGER NOT NULL,ends INTEGER NOT NULL,revoked INTEGER,
    PRIMARY KEY(org,app,grant_id),CHECK(ends>starts),
    FOREIGN KEY(org,app,role) REFERENCES iam_role(org,app,role),
    FOREIGN KEY(org,subject) REFERENCES iam_subject(org,subject)) STRICT;
  CREATE INDEX iam_by_subject ON iam_assignment(org,subject,revoked,ends);
  CREATE INDEX iam_active ON iam_assignment(org,app,subject,revoked,starts,ends);`,
  installIdentity: `CREATE TABLE people(id TEXT PRIMARY KEY,name TEXT NOT NULL,hash TEXT NOT NULL,active INTEGER NOT NULL,revision INTEGER NOT NULL,
     clients TEXT NOT NULL, actions TEXT NOT NULL) STRICT;
    CREATE TABLE registrations(client TEXT PRIMARY KEY, definition TEXT NOT NULL,enabled INTEGER NOT NULL) STRICT;
    CREATE TABLE sessions(kind TEXT NOT NULL,locator TEXT NOT NULL,uid TEXT,account TEXT,client TEXT,family TEXT,device TEXT,sid TEXT,
     consumed INTEGER,expiry INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(kind,locator)) STRICT;
    CREATE INDEX find_uid ON sessions(kind,uid);
    CREATE INDEX find_family ON sessions(family);
    CREATE INDEX find_account ON sessions(account,client,sid);
    CREATE INDEX find_expiry ON sessions(expiry);
    CREATE TABLE invalidated(dimension TEXT PRIMARY KEY,at INTEGER NOT NULL) STRICT;
    CREATE TABLE signing(kid TEXT PRIMARY KEY,state TEXT NOT NULL,end_at INTEGER,key BLOB NOT NULL) STRICT;
    CREATE TABLE history(event TEXT PRIMARY KEY,subject TEXT NOT NULL,client TEXT,kind TEXT NOT NULL,at INTEGER NOT NULL,actor TEXT NOT NULL) STRICT;
    CREATE INDEX revoked_apps ON history(subject,client) WHERE kind='revoke';
    CREATE TABLE delivery(event TEXT REFERENCES history(event),client TEXT NOT NULL,revision INTEGER NOT NULL,confirmed INTEGER,sequence INTEGER NOT NULL,PRIMARY KEY(event,client), UNIQUE(client,sequence)) STRICT;
    CREATE TABLE custody(id TEXT PRIMARY KEY,definition TEXT NOT NULL,family TEXT NOT NULL,expires INTEGER NOT NULL,material BLOB NOT NULL) STRICT;
    CREATE TABLE custody_log(id TEXT PRIMARY KEY,kind TEXT NOT NULL,approval TEXT NOT NULL,at INTEGER NOT NULL) STRICT;
    CREATE TABLE used(id TEXT PRIMARY KEY,expiry INTEGER NOT NULL) STRICT;`,
} as const

export function installDirectory(db: DatabaseSync) {
  db.exec(schemas.installDirectory)
}
export function installIdentity(db: DatabaseSync) {
  db.exec(schemas.installIdentity)
}
