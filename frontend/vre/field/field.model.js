import _ from 'lodash';
import Backbone from 'backbone';
import {
    canonicalSort,
    typeTranslation,
} from '../utils/generic-functions';
import {
    properties,
    biblioProperties,
    bioProperties,
} from "../utils/record-ontology";
import {getStringLiteral} from "../utils/jsonld.model";
import { FilteredCollection } from '../utils/filtered.collection.js';
import { MappedCollection } from '../utils/mapped.collection.js';

/**
 * Given the `value` attribute of a field flattened using {@link FlatterFields},
 * get the normalized "summary text" if available and otherwise the original
 * text from the source database.
 * @param {Object} value - the specific value to get the display of
 * @return {string}
 */
function summaryOrOriginalText(value) {
    return value['edpoprec:summaryText'] || value['edpoprec:originalText'];
}

const namingFields = ['edpoprec:title', 'edpoprec:name'];

/**
 * Original value of a field in a record.
 * @class
 * @extends Backbone.Model
 */
export var Field = Backbone.Model.extend(/**
                                          * @lends Field.prototype
                                          */{
    /**
     * @member {string} #attributes.key
     * @description IRI (prefixed name) of the field.
     */
    /**
     * @member {string|string[]} #attributes.value
     * @description Original value(s) for the field in the given record.
     */

    idAttribute: 'key',
    /**
     * Get the default rendering of the field
     *
     * @param {Annotations} annotations - Optional annotations for the field
     * @return {string}
     */
    getMainDisplay(annotations = null) {
        // Currently, only normalizedText is supported.
        let value = this.get('value') || [];
        if (!_.isArray(value)) value = [value];
        const relevantEdits = annotations ? _.chain(annotations.models)
              .map('attributes')
              .filter({'edpopcol:field': this.id}) : _.chain([]);
        const correctedValues = relevantEdits.map('edpopcol:originalText').value();
        const preservedValues = _.chain(value)
              .keyBy('edpoprec:originalText')
              .omit(correctedValues)
              .map(summaryOrOriginalText)
              .value();
        const corrections = relevantEdits.map('text').value();
        const displayValues = preservedValues.concat(corrections);
        if (_.includes(namingFields, this.id)) {
            return _.chain(displayValues).sortBy('length').first().value();
        }
        return displayValues.join(' ; ');
    },
    getFieldInfo() {
        const property = properties.get(this.id);
        if (property) {
            return {
                name: getStringLiteral(property.get("skos:prefLabel")),
                description: getStringLiteral(property.get("skos:description")),
            };
        } else {
            return {name: this.id};
        }
    },
    getLinkedUri() {
        var value = this.get('value');
        return value && value['edpoprec:authorityRecord'] && value['edpoprec:authorityRecord']['@id'];
    }
});

/**
 * Find the set of properties that apply to the given record.
 * Mostly an implementation detail of {@link FlatFields} and
 * {@link FlatterFields}.
 */
function selectProperties(record) {
    return (
        typeTranslation(record).isBibliographical ?
        biblioProperties : bioProperties
    );
}

/**
 * This is an alternative, flat representation of the fields in a given
 * option.record. Its purpose is to be easier to represent and manage from
 * a view.
 *
 * normal: {id, uri, content}
 * flat alternative: [{key, value}]
 *
 * Note that we extend directly from Backbone.Collection rather than from
 * APICollection and that we don't set a URL. This is because we only talk
 * to the server through the underlying Record model.
 * @class
 * @extends Backbone.Collection
 */
export var FlatFields = Backbone.Collection.extend(/**
                                                    * @lends FlatFields.prototype
                                                    */{
    model: Field,
    comparator: function(item) {
        return canonicalSort(item.attributes.key);
    },
    initialize: function(models, options) {
        _.assign(this, _.pick(options, ['record']));
        const fields = this.toFlat(this.record);
        this.set(fields);
        // Do the above line again when the record changes.
        this.listenTo(this.record, 'change', _.flow([this.toFlat, this.set]));
    },
    toFlat: function(record) {
        const properties = selectProperties(record);
        const fields = properties.map(prop => ({
            key: prop.id,
            value: record.get(prop.id),
        }));
        return fields;
    },
});

/**
 * Like {@link FlatFields}, but even flatter: if a field is repeated, every
 * value is represented with a separate `{key, value}` pair.
 * @class
 * @extends FlatFields
 */
export var FlatterFields = FlatFields.extend({
    modelId: function(fieldAttrs) {
        const value = fieldAttrs.value;
        const id = value && value['@id'];
        return `${fieldAttrs.key} -- ${id}`;
    },
    toFlat: function(record) {
        const properties = selectProperties(record);
        return properties.reduce((fields, prop) => {
            let value = record.get(prop.id);
            if (!value) return fields;
            if (!_.isArray(value)) value = [value];
            return fields.concat(_.map(value, v => ({key: prop.id, value: v})));
        }, []);
    },
});

/**
 * Internal helper for extracting original text values from flattened fields.
 * @param {Field} model - Instance to retrieve original text from.
 * @returns {string} The original text.
 */
function valueAttribute(model) {
    return model.get('value')['edpoprec:originalText'];
}

/**
 * Internal helper for extracting the original text part of the selector of an
 * {@link Annotation}.
 * @param {Annotation} correction - Instance to retrieve `edpopcol:originalText`
 * from.
 * @returns {string} Content of the original text selector.
 */
function originalTextSelector(correction) {
    return correction.get('edpopcol:originalText');
}

// Order in which we want to display different types of values in the view.
const fieldEntryTypeOrder = [
    'originalValue',
    'deletion',
    'danglingDeletion',
    'correction',
    'danglingCorrection',
    'addition',
    'wholeField',
];

const alphabet = 'abcdefghijklmnopqrstuvwxyz';

/**
 * Object of the form `{tagname: letter}`. The tag names are used as mnemonics,
 * the letters are used as a string prefix for sorting purposes.
 * @type {Object.<string, string>}
 */
export const fieldEntryTag = _.chain(fieldEntryTypeOrder)
    .invert()
    .mapValues(_.propertyOf(alphabet))
    .value();

/**
 * Attributes for {@link CombinedFieldValues#model} representing an original
 * field value, correction, deletion, addition, or the field as a whole. The
 * latter variant exists purely as a slot that the user can interact with in
 * order to create more additions.
 * @typedef {Object} RecordFieldValueAttributes
 * @property {string} id - Composition of the original text and/or the
 * corrected/added value, if applicable. Original value and edited value are
 * included in that order and separated by a right-pointing arrow glyph. In case
 * of an addition, the id starts with this arrow; in case of an unedited value,
 * the arrow is omitted. Prefixed field IRI if neither is applicable, i.e., if
 * representing the field as a whole.
 * @property {string} order - String prefix from {@link fieldEntryTag} for
 * sorting purposes.
 * @property {Field} [original] - Original value in the record, either as the
 * target of representation or as referenced from the edit. May be `undefined`
 * in case of a dangling edit.
 * @property {Annotation} [edit] - Correction, addition or deletion. If present,
 * this is the target of representation.
 * @property {string} [originalText] - Convenience copy of
 * `original.get('value')['edpoprec:originalText']` if present, or
 * `edit.get('edpopcol:originalText')` in case of a dangling edit.
 * @property {string} [correctedText] - Added or corrected value if applicable.
 * Convenience copy of `edit.get('text')`.
 * @property {string} [authorityRecord] - Authority record URL to be used as
 * hyperlink. Sourced from the original value if uncorrected, from the
 * correction or the addition otherwise.
 * @property {string} [summaryText] - Convenience copy of either
 * `edit.get('text')` or `original.get('value')['edpoprec:summaryText']`, if
 * present.
 * @property {string} [iiifManifest] - URL of a IIIF manifest for a
 * digitization. Sourced from the original value if uncorrected, from the
 * correction or the addition otherwise.
 * @property {string} [previewurl] - URL of a preview image for a digitization.
 * Sourced from the original value if uncorrected, from the correction or the
 * addition otherwise.
 * @property {string} [url] - URL of a full-scale image for a digitization.
 * Sourced from the original value if uncorrected, from the correction or the
 * addition otherwise.
 * @property {boolean} [isFirst] - `true` if the model appears first in its
 * encompassing {@link CombinedFieldValues} instance.
 * @property {boolean} [dangling] - `true` if the edit refers to a value that is
 * no longer present in the original record.
 * @property {boolean} [digitization] - `true` if the instance is associated
 * with an `edpoprec:digitization` field.
 * @property {boolean} [uncorrected] - `true` if the instance represents an
 * unedited original value in the record. Mutually exclusive with `deletion`,
 * `correction`, `addition` and `field`.
 * @property {boolean} [deletion] - `true` if the instance represents an edit
 * that marks an original value as deleted. May be dangling if the marked value
 * is no longer present in the original record. Mutually exclusive with
 * `uncorrected`, `correction`, `addition` and `field`.
 * @property {boolean} [correction] - `true` if the instance represents an edit
 * that changes an original value into something else. May be dangling if the
 * marked value is no longer present in the original record. Mutually exclusive
 * with `uncorrected`, `deletion`, `addition` and `field`.
 * @property {boolean} [addition] - `true` if the instance represents an edit
 * that adds a separate new value. Mutually exclusive with `uncorrected`,
 * `deletion`, `correction` and `field`.
 * @property {boolean} [field] - `true` if the instance represents the field as
 * a whole. Mutually exclusive with `uncorrected`, `deletion`, `correction` and
 * `addition`.
 */

/**
 * Convert an original value to presentation attributes.
 * @param {Field} original
 * @returns {RecordFieldValueAttributes}
 */
function wrapUncorrected(original) {
    var value = original.get('value'),
        originalText = value['edpoprec:originalText'],
        authorityObj = value['edpoprec:authorityRecord'],
        authorityRecord = authorityObj && authorityObj['@id'],
        summaryText = value['edpoprec:summaryText'],
        iiifManifest = value['edpoprec:iiifManifest'],
        previewUrl = value['edpoprec:previewUrl'],
        url = value['edpoprec:url'];
    return {
        id: originalText,
        uncorrected: true,
        order: fieldEntryTag.originalValue,
        original,
        originalText,
        summaryText,
        authorityRecord,
        iiifManifest,
        previewUrl,
        url,
    };
}

/**
 * Attributes that we want to copy from an edit to an instance of {@link
 * RecordFieldValueAttributes} for easy access.
 * @type {string[]}
 */
export
var linkAttributes = 'authorityRecord iiifManifest previewUrl url'.split(' ');

/**
 * Create an object that contains the {@link linkAttributes} from an edit as
 * well as everything in `otherAttrs`.
 * @param {Annotation} edit
 * @param {Object} otherAttrs
 * @returns {Object}
 */
function copyLinks(edit, otherAttrs) {
    return _.assign(edit.pick(linkAttributes), otherAttrs);
}

/**
 * Convert a correction or deletion to presentation attributes.
 * @param {Array} pair - Tuple of an original value and an edit.
 * @param {Field} pair[0] - Original value.
 * @param {Annotation} pair[1] - Edit.
 * @returns {RecordFieldValueAttributes}
 */
function wrapCorrection(pair) {
    const original = pair[0];
    const edit = pair[1];
    const originalText = originalTextSelector(edit);
    if (edit.get('marksDeletion')) return {
        id: originalText + ' →',
        deletion: true,
        dangling: !original,
        edit,
        order: (
            original ? fieldEntryTag.deletion
                     : fieldEntryTag.danglingDeletion
        ),
        original,
        originalText,
    };
    const correctedText = edit.get('text');
    return copyLinks(edit, {
        id: originalText + ' → ' + correctedText,
        correction: true,
        dangling: !original,
        edit,
        order: (
            original ? fieldEntryTag.correction
                     : fieldEntryTag.danglingCorrection
        ),
        original,
        originalText,
        correctedText,
        summaryText: correctedText,
    });
}

/**
 * Convert an addition to presentation attributes.
 * @param {Annotation} edit
 * @returns {RecordFieldValueAttributes}
 */
function wrapAddition(edit) {
    const addedValue = edit.get('text');
    return copyLinks(edit, {
        id: '→ ' + addedValue,
        addition: true,
        edit,
        order: fieldEntryTag.addition,
        correctedText: addedValue,
        summaryText: addedValue,
    });
}

/**
 * Modify `attributes` in place by adding a `digitization` property with the
 * value `true`. This is an internal helper for {@link
 * CombinedFieldValues#combineValues}.
 * @param {Object} attributes
 */
function markDigitization(attributes) {
    attributes.digitization = true;
}

/**
 * Common properties of {@link CombinedFieldValues} and {@link RecordField}.
 * Also passed in options to the `RecordField` constructor.
 * @interface RecordFieldData
 */
/**
 * Original values of the current field in the current record.
 * @member {FilteredCollection<FlatterFields>} RecordFieldData#values
 */
/**
 * Edits made on the current field in the current record.
 * @member {FilteredCollection<Annotations>} RecordFieldData#annotations
 */

/**
 * Presentation-oriented collection with all original field values as well as
 * all edits for a single field of a given record. In addition, a single entry
 * is included to represent the field as a whole. Each model in the collection
 * has attributes according to {@link RecordFieldValueAttributes}.
 * @class
 * @extends Backbone.Collection
 * @implements {RecordFieldData}
 */
export var CombinedFieldValues = Backbone.Collection.extend(/**
                            @lends CombinedFieldValues.prototype
                                                             */{
    comparator: function(model) {
        return model.get('order') + model.id;
    },

    /**
     * ID that coincides with the ID of the current field.
     * @member {string} id
     */
    /**
     * @member model
     * @class
     * @extends Backbone.Model
     */
    /**
     * @member {RecordFieldValueAttributes} model#attributes
     */

    /**
     * @param {FieldValue[]} [models]
     * @param {Object} options
     * @param {RecordField} options.recordField - Model representing the
     * combination of record and field for which the values and edits are to be
     * computed.
     */
    initialize: function(models, options) {
        /** @member {RecordField} */
        this.recordField = options.recordField;
        _.assign(this, _.pick(options.recordField, ['values', 'annotations', 'id']));
        this.combineValues()
            // Why change and not just update? Because of Backbone#4306.
            .listenTo(this.values, 'update change', this.combineValues)
            .listenTo(this.annotations, 'update change', this.combineValues)
            .trackFirst()
            .on('update', this.trackFirst);
    },

    /**
     * Recompute the contents of the collection, i.e., all attributes of all
     * models, based on the current {@link #values} and {@link #annotations}.
     * @listens #values~event:update
     * @listens #annotations~event:update
     * @returns {CombinedFieldValues} this
     */
    combineValues: function() {
        // Create an index to find original values by their `originalText`.
        // TODO replace keyBy by indexBy when moving to Underscore
        // (will be able to use Collection#indexBy)
        const originalIndex = _.keyBy(this.values.models, valueAttribute);
        const getOriginal = _.propertyOf(originalIndex);
        // Group the edits by which `originaText` they reference.
        const annotationTiers = this.annotations.groupBy('edpopcol:originalText');
        const getAnnotations = _.propertyOf(annotationTiers);
        // List just the original values that have edits.
        const referencedOriginals = _.chain(annotationTiers)
              .omit('undefined').keys().value();
        // Version of the original value index without the edited values.
        const uncorrectedOriginals = _.omit(originalIndex, referencedOriginals);
        // Edits that correct or delete-mark an original value.
        const corrections = _.chain(referencedOriginals)
              .map(getAnnotations).flatten().value();
        // Additions are edits not associated with an original value.
        const additions = annotationTiers['undefined'];
        // Original values with edits, in the same order as they appear in
        // `corrections`. This array may contain duplicates.
        const correctedOriginals = _.chain(corrections)
              .map(originalTextSelector)
              .map(getOriginal).value();
        // Make pairs of edits with their originals so we can pass them to
        // `wrapCorrection` together.
        const correctionPairs = _.zip(correctedOriginals, corrections);
        // Combine everything into a big array of `RecordFieldValueAttributes`.
        // We always include one entry for the field as a whole.
        const allAttributes = [
            {id: this.id, field: true, order: fieldEntryTag.wholeField},
        ].concat(
            _.map(uncorrectedOriginals, wrapUncorrected),
            _.map(correctionPairs, wrapCorrection),
            _.map(additions, wrapAddition),
        );
        if (this.id === 'edpoprec:digitization') {
            _.each(allAttributes, markDigitization);
        }
        this.set(allAttributes);
        return this;
    },

    /**
     * Ensure that the first model in the collection has an `{isFirst: true}`
     * attribute and that the other models lack this attribute.
     * @listens ~event:update
     * @returns {CombinedFieldValues} this
     */
    trackFirst: function() {
        if (this._first === this.first()) return this;
        if (this._first) this._first.unset('isFirst');
        this._first = this.first();
        if (this._first) this._first.set('isFirst', true);
        return this;
    },
});

/**
 * @typedef {Object} RecordFieldAttributes
 * @property {module:'../utils/jsonld.model.js'.JsonLdModel} field
 * @property {module:'../record/record.model.js'.Record} record
 */

/**
 * Presentation-oriented model representing a specific field within a specific
 * record, with all associated values and edits. Its `content` member is an
 * instance of {@link CombinedFieldValues}. We have both a model and a
 * collection at this level of representation, to cater to different use cases
 * in the view.
 * @class
 * @extends Backbone.Model
 * @implements {RecordFieldData}
 */
export var RecordField = Backbone.Model.extend(/**
                                                * @lends RecordField.prototype
                                                */{
    /**
     * @param {RecordFieldAttributes} attributes
     * @param {RecordFieldData} options
     */
    initialize: function(attributes, options) {
        var field = this.get('field');
        if (field) this.set('id', field.id);
        this.values = new FilteredCollection(options.values, {
            key: this.id,
        });
        this.annotations = new FilteredCollection(options.annotations, {
            'edpopcol:field': this.id,
        });
        /** @member {CombinedFieldValues} */
        this.content = new CombinedFieldValues(null, {recordField: this});
    },

    fieldInfo() {
        const field = this.get('field');
        return {
            name: getStringLiteral(field.get("skos:prefLabel")),
            description: getStringLiteral(field.get("skos:description")),
        };
    },
});

/**
 * Given a record with associated data, generate a callback that maps a given
 * field from the `edpoprec:` ontology to the corresponding {@link RecordField}.
 * @param {module:'../record/record.model.js'.Record} record
 * @param {FlatterFields} values
 * @param {Annotations} annotations
 * @returns {field2recordField~curried}
 */
function field2recordField(record, values, annotations) {
    /**
     * @callback field2recordField~curried
     * @param {JsonLdModel} field - Field property from the `edpoprec:`
     * ontology.
     * @returns {RecordField}
     */
    return function(field) {
        return new RecordField({field, record}, {values, annotations});
    };
}

/**
 * Given a record, generate a matching collection of {@link RecordField} for
 * each applicable field from the `edpoprec:` ontology.
 * @param {module:'../record/record.model.js'.Record} record
 * @returns {RecordFields}
 */
export function presentableContents(record) {
    const values = new FlatterFields(null, {record});
    const annotations = record.getAnnotations();
    const fields = selectProperties(record);
    const contents = new MappedCollection(
        fields,
        field2recordField(record, values, annotations)
    );
    _.assign(contents, {record, values, annotations});
    return contents;
}

/**
 * Collection of {@link RecordField} models with additional properties, intended
 * as a comprehensive datastructure containing all information a view might need
 * to render a record's fields and edits.
 * @typedef {Backbone.Collection} RecordFields
 */
/**
 * @member RecordFields#model
 * @class
 * @extends RecordField
 */
/**
 * @member {module:'../record/record.model.js'.Record} RecordFields#record
 */
/**
 * @member {FlatterFields} RecordFields#values
 */
/**
 * @member {Annotations} RecordFields#annotations
 */
