import uuid

from edpop_explorer import Reader, BIBLIOGRAPHICAL, BibliographicalRecord
from rdflib import URIRef


class CopiedRecordReader(Reader):
    READERTYPE = BIBLIOGRAPHICAL
    CATALOG_URIREF = URIRef("https://edpop.hum.uu.nl/readers/copied-records")
    IRI_PREFIX = URIRef("https://edpop.hum.uu.nl/readers/copied-records/")
    SHORT_NAME = "Copied record record"


def copy_record():
    record = BibliographicalRecord(from_reader=CopiedRecordReader)
    record.identifier = str(uuid.uuid4())
    return record
