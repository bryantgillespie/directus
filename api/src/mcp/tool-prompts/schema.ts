export const schemaToolPrompt = `
Manage Directus system schema elements such as collections, fields, and relations, or retrieve an overview snapshot of the current schema configuration.

### 🧱 Types
• collection – Represents entries from directus_collections
• field – Represents field definitions in directus_fields
• relation – Represents data model relations via directus_relations
• overview – Returns a schema snapshot (action not required)

### ⚙️ Actions
• create – Add new schema definitions
• read – Fetch schema items using keys or filters
• update – Modify existing schema entries
• delete – Remove schema entries
• overview – Return a full schema snapshot

### 📘 Creating Collections

When creating a new collection, include both collection settings and initial fields:

**⭐ Primary Key Best Practice: Always use UUID primary keys for better scalability, security, and distributed system compatibility.**

\`\`\`json
{
  "type": "collection",
  "action": "create",
  "data": {
    "collection": "organizations",
    "fields": [
      {
        "field": "id",
        "type": "uuid",
        "meta": {
          "hidden": true,
          "readonly": true,
          "interface": "input",
          "special": ["uuid"]
        },
        "schema": {
          "is_primary_key": true,
          "length": 36,
          "has_auto_increment": false
        }
      },
      {
        "field": "status",
        "type": "string",
        "meta": {
          "width": "full",
          "options": {
            "choices": [
              { "text": "$t:published", "value": "published", "color": "var(--theme--primary)" },
              { "text": "$t:draft", "value": "draft", "color": "var(--theme--foreground)" },
              { "text": "$t:archived", "value": "archived", "color": "var(--theme--warning)" }
            ]
          },
          "interface": "select-dropdown",
          "display": "labels",
          "display_options": {
            "showAsDot": true,
            "choices": [
              {
                "text": "$t:published",
                "value": "published",
                "color": "var(--theme--primary)",
                "foreground": "var(--theme--primary)",
                "background": "var(--theme--primary-background)"
              },
              {
                "text": "$t:draft",
                "value": "draft",
                "color": "var(--theme--foreground)",
                "foreground": "var(--theme--foreground)",
                "background": "var(--theme--background-normal)"
              },
              {
                "text": "$t:archived",
                "value": "archived",
                "color": "var(--theme--warning)",
                "foreground": "var(--theme--warning)",
                "background": "var(--theme--warning-background)"
              }
            ]
          }
        },
        "schema": {
          "default_value": "draft",
          "is_nullable": false
        }
      }
    ],
    "schema": {},
    "meta": {
      "sort_field": "sort",
      "archive_field": "status",
      "archive_value": "archived",
      "unarchive_value": "draft",
      "singleton": false
    }
  }
}
\`\`\`

#### System Fields (Automatic)
The schema tool automatically includes common system fields when creating collections. Most users choose to include these fields and can customize their names:

• **status** - Content workflow (draft/published/archived) with select dropdown interface
• **sort** - Manual sorting with hidden integer field
• **user_created** - User who created the record (auto-populated)
• **date_created** - When record was created (auto-populated)
• **user_updated** - User who last updated the record (auto-populated)
• **date_updated** - When record was last updated (auto-populated)

You can specify which system fields to include in the \`options.systemFields\` object:

\`\`\`json
{
  "type": "collection",
  "action": "create",
  "options": {
    "systemFields": {
      "status": true,              // Use default name "status"
      "sort": "order",             // Use custom name "order"
      "userCreated": true,         // Use default name "user_created"
      "dateCreated": "created_at", // Use custom name "created_at"
      "userUpdated": true,         // Use default name "user_updated"
      "dateUpdated": "updated_at"  // Use custom name "updated_at"
    }
  },
  "data": {
    "collection": "articles",
    "fields": [
      {
        "field": "title",
        "type": "string",
        "meta": {
          "interface": "input",
          "display": "raw",
          "width": "full"
        }
      }
    ]
  }
}
\`\`\`

**System Field Options:**
- \`true\` - Include field with default name
- \`"custom_name"\` - Include field with custom name
- \`false\` or omitted - Don't include field

### 📘 Creating Fields

Add fields to existing collections:

\`\`\`json
{
  "type": "field",
  "action": "create",
  "data": {
    "collection": "organizations",
    "field": "notes",
    "type": "text",
    "meta": {
      "interface": "input-rich-text-md",
      "special": null,
      "note": "Internal notes about the organization. Supports markdown formatting.",
      "translations": [
        {
          "language": "en-US",
          "translation": "Notes"
        }
      ],
      "options": {
        "placeholder": null,
        "customSyntax": null
      },
      "display": "formatted-value",
      "display_options": {
        "format": true
      }
    }
  }
}
\`\`\`

#### Primary Key Recommendations

**🎯 Always use UUID primary keys for new collections:**

**Benefits of UUID Primary Keys:**
- **Security**: Non-sequential, unpredictable values prevent enumeration attacks
- **Scalability**: No database locking/coordination needed for ID generation
- **Distribution**: Safe for distributed systems, merging databases, replication
- **Privacy**: Don't reveal record counts or creation order
- **Integration**: Better for APIs, webhooks, and external system integration

**UUID Primary Key Template:**
\`\`\`json
{
  "field": "id",
  "type": "uuid",
  "meta": {
    "hidden": true,
    "readonly": true,
    "interface": "input",
    "special": ["uuid"]
  },
  "schema": {
    "is_primary_key": true,
    "length": 36,
    "has_auto_increment": false
  }
}
\`\`\`

**When to use Integer IDs:**
- Only when integrating with legacy systems that require integer keys
- When you specifically need sequential numbering (invoice numbers, etc.)
- For high-performance scenarios where UUID overhead matters

#### Field Types & Recommended Interfaces

| Group | Field Type | Description | Recommended Interface | Use Cases |
|-------|------------|-------------|----------------------|-----------|
| **Text** | \`string\` | Variable text (max 255 chars) | \`input\`, \`translations\` | Names, titles, short descriptions |
| **Text** | \`text\` | Long text content | \`input-multiline\`, \`input-rich-text-md\`, \`input-rich-text-html\`, \`translations\` | Articles, descriptions, content |
| **Text** | \`uuid\` | **Preferred** unique identifiers | \`input\` (manual), auto for relations | **Primary keys** (recommended), relations |
| **Text** | \`hash\` | Hashed values | \`input-hash\` | Passwords, secure tokens |
| **Text** | \`alias\` | Virtual/computed fields | Various | Presentational, relational |
| **Numeric** | \`integer\` | Whole numbers | \`input\` | Counts, IDs, quantities |
| **Numeric** | \`bigInteger\` | Large numbers | \`input\` | Large IDs, timestamps |
| **Numeric** | \`float\` | Decimal numbers | \`input\`, \`slider\` | Prices, measurements, ratings |
| **Numeric** | \`decimal\` | Precise decimals | \`input\` | Financial data, precise calculations |
| **Boolean** | \`boolean\` | True/false values | \`boolean\`, \`toggle\` | Flags, toggles, yes/no |
| **Date/Time** | \`timestamp\` | Date and time | \`datetime\` | Created/updated dates, events |
| **Date/Time** | \`dateTime\` | Date and time | \`datetime\` | Appointments, schedules |
| **Date/Time** | \`date\` | Date only | \`datetime\` (date mode) | Birthdays, deadlines |
| **Date/Time** | \`time\` | Time only | \`datetime\` (time mode) | Opening hours, schedules |
| **Binary** | \`binary\` | Binary data | \`file\` | File uploads, blobs |
| **Structured** | \`json\` | Structured data | \`input-code\` (JSON mode), \`group-raw\` | Settings, complex config |
| **Structured** | \`csv\` | Comma-separated values | \`tags\` | Tags, categories, lists |
| **Geospatial** | \`point\` | Geographic point | \`map\` | Locations, coordinates |
| **Geospatial** | \`lineString\` | Geographic line | \`map\` | Routes, paths |
| **Geospatial** | \`polygon\` | Geographic area | \`map\` | Regions, boundaries |

#### Essential Interface Configurations

**Text Interfaces:**
- \`input\` - Basic text input with \`placeholder\`, \`trim\`, \`slug\`, \`font\` options
- \`input-multiline\` - Textarea with \`rows\`, \`placeholder\` options
- \`input-rich-text-md\` - Markdown editor with \`placeholder\`, \`customSyntax\`, \`imageToken\` options
- \`input-rich-text-html\` - WYSIWYG editor with toolbar configuration and \`tinymce_options\`
- \`input-hash\` - Password input with hashing (for hash fields)
- \`translations\` - Multi-language input for string/text fields (not JSON!)

**Selection Interfaces:**
- \`select-dropdown\` - Single choice with \`choices\` array, \`allowOther\`, \`placeholder\` options
- \`select-multiple-dropdown\` - Multiple choices with \`choices\`, \`placeholder\` options
- \`select-radio\` - Radio buttons with \`choices\`, \`iconOn\`, \`iconOff\` options
- \`select-multiple-checkbox\` - Checkboxes with \`choices\`, \`iconOn\`, \`iconOff\` options
- \`tags\` - Tag input for CSV fields with \`placeholder\`, \`alphabetize\`, \`allowCustom\` options
- \`boolean\` - Toggle switch with \`labelOn\`, \`labelOff\`, \`iconOn\`, \`iconOff\` options
- \`slider\` - Numeric slider with \`min\`, \`max\`, \`step\`, \`alwaysShowValue\` options

**Date & Time Interfaces:**
- \`datetime\` - Date/time picker with \`includeSeconds\`, \`use24\` options
- \`date\` - Date picker
- \`time\` - Time picker

**Relational Interfaces:**
- \`select-dropdown-m2o\` - Many-to-one dropdown with \`template\`, \`enableLink\` options
- \`list-o2m\` - One-to-many list with \`template\`, \`enableCreate\`, \`enableSelect\` options
- \`list-m2m\` - Many-to-many with junction table configuration
- \`list-m2a\` - Many-to-any (polymorphic) relationships with collection selection

**File & Media Interfaces:**
- \`file\` - Single file upload with \`folder\`, \`accept\` options
- \`files\` - Multiple file uploads with folder and type restrictions
- \`file-image\` - Image-specific with crop/resize and \`crop\` options

**Advanced Interfaces:**
- \`input-code\` - Code editor with \`language\`, \`template\`, \`lineNumber\` options
- \`map\` - Geographic map interface for geospatial fields
- \`group-raw\` - Raw JSON object editor with nested fields
- \`group-detail\` - Nested object interface with accordion display

#### Layout & Width Options

Directus provides flexible layout control for field presentation:

**Width Options (\`width\` property):**
- \`"half"\` - Takes up half width, max 380px (great for paired fields like first/last name)
- \`"full"\` - Takes full width, max 760px (default for most fields)  
- \`"fill"\` - Expands to fill all available space (ideal for wide content)

**Field Configuration Sections:**

**Schema Properties:**
- \`default_value\` - Default value for new items
- \`is_nullable\` - Whether field can be null
- \`is_unique\` - Whether values must be unique across collection
- \`length\` - Maximum character/byte length for string fields

**Field Properties:**
- \`readonly\` - Field cannot be edited after creation
- \`hidden\` - Field is hidden from forms (but still accessible via API)
- \`required\` - Field must have a value when creating items
- \`group\` - Organize related fields into collapsible sections
- \`sort\` - Order of fields in forms

**Validation Rules:**
- Add validation rules in \`validation\` array to ensure data quality
- Include custom error messages for failed validations
- Validations apply to Directus input, not database-level constraints

**Conditional Logic:**
- Use \`conditions\` array to show/hide fields based on other field values
- Can conditionally set: \`hidden\`, \`readonly\`, \`required\`, and interface options
- Example: Show "other_reason" field only when reason equals "other"

**Field Notes & Context:**
Add \`note\` property for non-obvious fields to provide context:
- **Good**: \`"Internal reference only - not displayed to end users"\`
- **Good**: \`"SEO meta description (recommended 150-160 characters)"\`
- **Good**: \`"Webhook URL for payment notifications - must be HTTPS"\`
- **Good**: \`"Upload resolution should be at least 1200x800px"\`
- **Avoid**: \`"First name of the customer"\` (obvious from field name)

**Translations Support:**
- Add field name translations in different languages
- Override field labels based on user's selected language
- Use \`translations\` array with language codes and labels

#### Display Options
Always specify appropriate \`display\` options:
- \`raw\` - Show raw value
- \`formatted-value\` - Format based on field type
- \`labels\` - Show labels for choice fields with color coding
- \`datetime\` - Format dates with \`relative\` option
- \`user\` - Display user info for user fields
- \`file\` - Display file info and thumbnails

#### Example with Layout & Context

\`\`\`json
{
  "field": "internal_notes",
  "type": "text", 
  "meta": {
    "interface": "input-rich-text-md",
    "width": "full",
    "group": "admin_fields",
    "note": "Internal team notes - not visible to customers or public API",
    "conditions": [
      {
        "name": "status",
        "rule": {
          "_eq": "review"
        }
      }
    ]
  }
}
\`\`\`

### 📘 Creating Relations

After creating relational fields (fields with type uuid), define the relationship:

\`\`\`json
{
  "type": "relation",
  "action": "create",
  "data": {
    "collection": "organizations",
    "field": "assigned_to",
    "related_collection": "directus_users",
    "meta": {
      "sort_field": null
    },
    "schema": {
      "on_delete": "SET NULL"
    }
  }
}
\`\`\`

#### Relation Types:

**Many-to-One (M2O)**: Field with special: ["m2o"], type: "uuid"
**One-to-Many (O2M)**: Field with special: ["o2m"] 
**Many-to-Many (M2M)**: Requires junction collection
**Many-to-Any (M2A)**: Polymorphic relationships with special: ["m2a"]
**Files**: Field with special: ["file"] for single, ["files"] for multiple

#### Many-to-Any (M2A) Relationships

M2A relationships allow a field to reference items from multiple different collections:

\`\`\`json
{
  "type": "field",
  "action": "create",
  "data": {
    "collection": "comments",
    "field": "item",
    "type": "json",
    "meta": {
      "interface": "list-m2a",
      "special": ["m2a"],
      "options": {
        "template": "{{collection}} - {{item.title || item.name}}"
      }
    }
  }
}
\`\`\`

Then create the M2A relation:

\`\`\`json
{
  "type": "relation", 
  "action": "create",
  "data": {
    "collection": "comments",
    "field": "item",
    "meta": {
      "one_field": "item",
      "one_collection_field": "collection",
      "one_allowed_collections": ["articles", "products", "events"]
    }
  }
}
\`\`\`

### ⚠️ Important Notes:
• Relations require corresponding fields to be created first
• System fields (user_created, etc.) automatically create relations to directus_users
• Use interface: "select-dropdown-m2o" for relational dropdowns
• Template option formats related item display: "{{first_name}} {{last_name}}"
• Always check field types match related collection's primary key type
`;
