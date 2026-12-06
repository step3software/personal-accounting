param(
    [Parameter(Mandatory=$true)][string]$WorkingCopy,
    [Parameter(Mandatory=$true)][string]$SourceJson,
    [Parameter(Mandatory=$true)][string]$ReviewJson,
    [Parameter(Mandatory=$true)][string]$ModelJson,
    [Parameter(Mandatory=$true)][string]$NodePath,
    [Parameter(Mandatory=$true)][string]$ModelScript
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Find-ReviewSheet($book, [string]$role, [string]$tableName) {
    foreach ($sheet in $book.Worksheets) {
        foreach ($table in $sheet.ListObjects) { if ($table.Name -eq $tableName) { return $sheet } }
    }
    $names = @($book.Worksheets | ForEach-Object { $_.Name })
    $name = $role
    $suffix = 2
    while ($names -contains $name) { $name = "$role $suffix"; $suffix++ }
    $sheet = $book.Worksheets.Add([Type]::Missing, $book.Worksheets.Item($book.Worksheets.Count))
    $sheet.Name = $name
    return $sheet
}

function Read-TableRows($sheet, [string]$tableName, $definition) {
    $table = $null
    foreach ($candidate in $sheet.ListObjects) { if ($candidate.Name -eq $tableName) { $table = $candidate; break } }
    if (-not $table -or $null -eq $table.DataBodyRange) { return }
    $headers = $table.HeaderRowRange.Value2
    $values = $table.DataBodyRange.Value2
    $formulaValues = $table.DataBodyRange.FormulaR1C1
    $savedRows = $table.DataBodyRange.Rows.Count
    $savedColumns = $table.ListColumns.Count
    for ($row = 1; $row -le $savedRows; $row++) {
        $record = [ordered]@{}
        $hasValue = $false
        $inputFormulas = [ordered]@{}
        for ($col = 1; $col -le $savedColumns; $col++) {
            $value = $values[$row, $col]
            if ($null -ne $value -and [string]$value -ne '') { $hasValue = $true }
            $header = [string]$headers[1, $col]
            $record[$header] = $value
            $editable = $header -in @("Decision", "Group", "Category", "Transaction type", "Direction", "Patterns", "Exact amount ($)", "Review note", "Manual category", "Priority", "Section") -or $header -notin $definition.headers
            if ($editable -and $formulaValues[$row, $col] -is [string] -and $formulaValues[$row, $col].StartsWith("=") -and $table.DataBodyRange.Cells.Item($row, $col).HasFormula) {
                $inputFormulas[$header] = $formulaValues[$row, $col]
            }
        }
        if ($hasValue) { $record["_formulasR1C1"] = $inputFormulas; [pscustomobject]$record }
    }
}

function Write-ReviewSheet($book, $definition) {
    $sheet = $book.Worksheets.Item($definition.name)
    $headerRow = if ($definition.headerRow) { [int]$definition.headerRow } else { 7 }
    $firstRow = $headerRow + 1
    $columnCount = $definition.headers.Count
    $rowCount = [Math]::Max(1, $definition.rows.Count)
    $lastRow = $rowCount + $headerRow
    $lastColumn = $columnCount + 1
    $table = $null
    foreach ($candidate in $sheet.ListObjects) { if ($candidate.Name -eq $definition.table) { $table = $candidate; break } }
    $previousEnd = $headerRow
    $previousColumns = 0
    if ($table) {
        $previousColumns = $table.ListColumns.Count
        if ($null -ne $table.DataBodyRange) {
            $previousEnd = $table.DataBodyRange.Row + $table.DataBodyRange.Rows.Count - 1
            [void]$table.DataBodyRange.ClearContents()
        }
        [void]$table.Resize($sheet.Range($sheet.Cells.Item($headerRow, 2), $sheet.Cells.Item($lastRow, $lastColumn)))
    } else {
        $headerValues = New-Object 'object[,]' 1,$columnCount
        for ($col = 0; $col -lt $columnCount; $col++) { $headerValues[0, $col] = [string]$definition.headers[$col] }
        $sheet.Range($sheet.Cells.Item($headerRow, 2), $sheet.Cells.Item($headerRow, $lastColumn)).Value2 = $headerValues
        $table = $sheet.ListObjects.Add(1, $sheet.Range($sheet.Cells.Item($headerRow, 2), $sheet.Cells.Item($lastRow, $lastColumn)), $null, 1)
        $table.Name = $definition.table
        $table.TableStyle = 'TableStyleLight1'
        $sheet.Cells.Item(2, 2).Value2 = [string]$definition.title
        $sheet.Cells.Item(3, 2).Value2 = [string]$definition.name
        $sheet.Range($sheet.Cells.Item(2, 2), $sheet.Cells.Item(2, $lastColumn)).Borders.Item(9).LineStyle = 1
        $sheet.Cells.Item(2, 2).Font.Size = 14
        $sheet.Columns.Item(1).ColumnWidth = 2
        for ($col = 0; $col -lt $columnCount; $col++) { $sheet.Columns.Item($col + 2).ColumnWidth = $definition.widths[$col] }
        $sheet.Activate()
        $book.Windows.Item(1).DisplayGridlines = $false
        $book.Windows.Item(1).SplitRow = $headerRow
        $book.Windows.Item(1).SplitColumn = if ($definition.role -eq 'Spending') { 3 } else { 2 }
        $book.Windows.Item(1).FreezePanes = $true
    }
    $headerValues = New-Object 'object[,]' 1,$columnCount
    for ($col = 0; $col -lt $columnCount; $col++) { $headerValues[0, $col] = [string]$definition.headers[$col] }
    $table.HeaderRowRange.Value2 = $headerValues
    if ($columnCount -gt $previousColumns) {
        for ($col = $previousColumns; $col -lt $columnCount; $col++) {
            $sheet.Columns.Item($col + 2).ColumnWidth = $definition.widths[$col]
            $newColumn = $sheet.Range($sheet.Cells.Item($firstRow, $col + 2), $sheet.Cells.Item($lastRow, $col + 2))
            $newColumn.Font.Name = 'Helvetica Neue'
            $newColumn.Font.Size = 10
            $newColumn.VerticalAlignment = -4108
        }
        $title = $sheet.Range($sheet.Cells.Item(2, 2), $sheet.Cells.Item(2, $lastColumn))
        $title.Borders.Item(9).LineStyle = 1
        $title.Borders.Item(9).Color = 0xDFD6CC
    }
    $noteRow = if ($definition.role -eq 'Spending') { 22 } else { 5 }
    $sheet.Cells.Item($noteRow, 2).Value2 = [string]$definition.note
    $sheet.Cells.Item($noteRow, 2).Font.Italic = $true
    if ($lastRow -gt $previousEnd) {
        $newRows = $sheet.Range($sheet.Cells.Item([Math]::Max($firstRow, $previousEnd + 1), 2), $sheet.Cells.Item($lastRow, $lastColumn))
        $newRows.Font.Name = 'Helvetica Neue'
        $newRows.Font.Size = 10
        $newRows.VerticalAlignment = -4108
        $newRows.RowHeight = 14
        $newRows.WrapText = $false
    }
    $values = New-Object 'object[,]' $rowCount,$columnCount
    for ($row = 0; $row -lt $definition.rows.Count; $row++) {
        for ($col = 0; $col -lt $columnCount; $col++) {
            $cell = $definition.rows[$row][$col]
            if ($null -ne $cell -and $cell -isnot [pscustomobject] -and ($cell -isnot [string] -or $cell.Length -gt 0)) { $values[$row, $col] = $cell }
        }
    }
    $body = $sheet.Range($sheet.Cells.Item($firstRow, 2), $sheet.Cells.Item($lastRow, $lastColumn))
    # Literal descriptions and notes must never become formulas.
    for ($col = 0; $col -lt $columnCount; $col++) {
        $header = [string]$definition.headers[$col]
        if ($col -lt $definition.canonicalHeaders.Count -and $header -notin @('Date', 'Posted date', 'First transaction', 'Last transaction', 'Amount ($)', 'Exact amount ($)', 'Rows', 'Source row', 'Matches')) {
            $sheet.Range($sheet.Cells.Item($firstRow, $col + 2), $sheet.Cells.Item($lastRow, $col + 2)).NumberFormat = '@'
        }
    }
    $body.Locked = $false
    $body.FormulaHidden = $false
    $body.Value2 = $values
    for ($col = 0; $col -lt $columnCount; $col++) {
        $column = $sheet.Range($sheet.Cells.Item($firstRow, $col + 2), $sheet.Cells.Item($lastRow, $col + 2))
        $header = [string]$definition.headers[$col]
        if ($header -in @('Date', 'Posted date', 'First transaction', 'Last transaction')) {
            $column.NumberFormat = 'mm/dd/yy'
            $column.HorizontalAlignment = -4152
        } elseif ($header -in @('Amount ($)', 'Exact amount ($)')) {
            $column.NumberFormat = '"$"#,##0.00;("$"#,##0.00);"$"0.00'
            $column.HorizontalAlignment = -4152
        } elseif ($header -in @('Rows', 'Source row', 'Matches')) {
            $column.NumberFormat = '#,##0'
            $column.HorizontalAlignment = -4152
        }
        $hasFormula = $false
        $usesR1C1 = $false
        $formulas = New-Object 'object[,]' $rowCount,1
        for ($row = 0; $row -lt $definition.rows.Count; $row++) {
            $cell = $definition.rows[$row][$col]
            if ($null -ne $cell -and $cell -is [pscustomobject] -and ($cell.formula -or $cell.formulaR1C1)) {
                $formulas[$row, 0] = if ($cell.formulaR1C1) { [string]$cell.formulaR1C1 } else { [string]$cell.formula }
                $usesR1C1 = $usesR1C1 -or [bool]$cell.formulaR1C1
                $hasFormula = $true
            } elseif ($cell -is [string] -and $cell.Length -gt 0) {
                $formulas[$row, 0] = "'" + $cell
            } else { $formulas[$row, 0] = $cell }
        }
        if ($hasFormula) {
            $column.NumberFormat = 'General'
            if ($usesR1C1) { $column.FormulaR1C1 = $formulas } else { $column.Formula = $formulas }
            # Excel can propagate a calculated-column formula despite a mixed array.
            # Restore literal runs afterwards so custom exceptions remain exceptions.
            $literalStart = -1
            for ($row = 0; $row -le $definition.rows.Count; $row++) {
                $cell = if ($row -lt $definition.rows.Count) { $definition.rows[$row][$col] } else { $null }
                $isFormula = $null -ne $cell -and $cell -is [pscustomobject] -and ($cell.formula -or $cell.formulaR1C1)
                if ($row -lt $definition.rows.Count -and -not $isFormula) {
                    if ($literalStart -lt 0) { $literalStart = $row }
                } elseif ($literalStart -ge 0) {
                    $literalValues = New-Object 'object[,]' ($row - $literalStart),1
                    for ($literal = $literalStart; $literal -lt $row; $literal++) {
                        $value = $definition.rows[$literal][$col]
                        if ($null -ne $value -and ($value -isnot [string] -or $value.Length -gt 0)) { $literalValues[($literal - $literalStart), 0] = $value }
                    }
                    $sheet.Range($sheet.Cells.Item($literalStart + $firstRow, $col + 2), $sheet.Cells.Item($row + $headerRow, $col + 2)).Value2 = $literalValues
                    $literalStart = -1
                }
            }
            $column.Font.Color = 0x008000
            if ($header -eq 'Matches') {
                $column.NumberFormat = '#,##0'
                [void]$column.Hyperlinks.Delete()
                for ($row = 0; $row -lt $definition.rows.Count; $row++) {
                    $cell = $definition.rows[$row][$col]
                    if ($cell.link) { [void]$sheet.Hyperlinks.Add($sheet.Cells.Item($row + $firstRow, $col + 2), '', [string]$cell.link) }
                }
            }
        }
    }
    foreach ($letter in $definition.inputs) {
        $inputRange = $sheet.Range($letter + $firstRow + ':' + $letter + $lastRow)
        $inputRange.Interior.Color = 0xCCF2FF
        $inputRange.Font.Color = 0xC00000
    }
    $table.HeaderRowRange.Interior.Color = 0xF2F2F2
    $table.HeaderRowRange.Font.Color = 0x303030
    $table.HeaderRowRange.Font.Size = 10
    $table.HeaderRowRange.HorizontalAlignment = -4108
    $table.HeaderRowRange.RowHeight = 14
    $table.ShowAutoFilter = $true
    if ($definition.role -eq 'Spending') { Write-SpendingPresentation $book $sheet $definition }
}

function Write-SpendingPresentation($book, $sheet, $definition) {
    $active = $sheet.Range('B2:R' + $definition.lastRow)
    $active.Font.Name = 'Helvetica Neue'
    $active.Font.Size = 10
    $active.VerticalAlignment = -4108
    $active.RowHeight = 14
    $active.WrapText = $false
    $active.Font.Color = 0x303030
    $sheet.Range('B2').Font.Size = 14
    $sheet.Range('B3').Value2 = [string]$sheet.Name
    $sheet.Range('C5').HorizontalAlignment = -4108
    $sheet.Range('B5:R23').ClearContents()
    foreach ($cell in $definition.cells) {
        $target = $sheet.Range([string]$cell.address)
        if ($cell.formula) { $target.NumberFormat = 'General'; $target.Formula = [string]$cell.formula }
        elseif ($null -ne $cell.value) {
            $target.NumberFormat = if ($cell.value -is [string]) { '@' } else { 'General' }
            $target.Value2 = $cell.value
        }
        if ($cell.format) { $target.NumberFormat = [string]$cell.format }
        if ($cell.link) {
            [void]$target.Hyperlinks.Delete()
            [void]$sheet.Hyperlinks.Add($target, '', [string]$cell.link)
        }
    }
    $money = '[>=0.005]"$"#,##0.00;[<=-0.005]("$"#,##0.00);"-";@'
    $sheet.Range('D9:R20').NumberFormat = $money
    $sheet.Range('D9:R21').HorizontalAlignment = -4152
    $sheet.Range('D25:R' + $definition.lastRow).NumberFormat = $money
    $sheet.Range('D25:R' + $definition.lastRow).HorizontalAlignment = -4152
    $sheet.Range('B8:R8').Interior.Color = 0xF2F2F2
    $sheet.Range('B8:R8').Font.Bold = $true
    $sheet.Range('B8:R8').HorizontalAlignment = -4108
    $sheet.Range('B24:R24').WrapText = $false
    $sheet.Range('B24:R24').RowHeight = 14
    foreach ($row in @(11,19)) {
        $sheet.Range('B' + $row + ':R' + $row).Font.Bold = $true
        $sheet.Range('B' + $row + ':R' + $row).Borders.Item(8).LineStyle = 1
        $sheet.Range('B' + $row + ':R' + $row).Borders.Item(8).Color = 0xDFD6CC
    }
    $sheet.Range('B10').IndentLevel = 1
    $sheet.Range('B20').Font.Italic = $true
    $sheet.Range('D21').NumberFormat = '0'
    $sheet.Range('F21').NumberFormat = '0'
    $sheet.Range('C25:C' + $definition.lastRow).Interior.Color = 0xCCF2FF
    $sheet.Range('C25:C' + $definition.lastRow).Font.Color = 0xC00000
    $sheet.Range('B22').Value2 = [string]$definition.note
    $sheet.Range('B22').Font.Italic = $true
    if ($sheet.Rows.Item(23).OutlineLevel -eq 1) { [void]$sheet.Rows.Item(23).Group() }
    $sheet.Range('G23:R23').Font.Italic = $true
    $sheet.Rows.Item(23).Hidden = $true
    $sheet.Columns.Item(1).ColumnWidth = 2.25
    $sheet.Range('B2:R2').Borders.Item(9).LineStyle = 1
    $sheet.Range('B2:R2').Borders.Item(9).Color = 0xDFD6CC

}


function Set-WorkbookCalculationDefaults([string]$filename) {
    # Excel omits default iteration values on save. Persist explicit workbook settings.
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::Open($filename, [IO.Compression.ZipArchiveMode]::Update)
    try {
        $entry = $archive.GetEntry('xl/workbook.xml')
        $reader = [IO.StreamReader]::new($entry.Open())
        try { $content = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $xml = [xml]$content
        $xml.PreserveWhitespace = $true
        $namespaces = [Xml.XmlNamespaceManager]::new($xml.NameTable)
        $namespaces.AddNamespace('m', 'http://schemas.openxmlformats.org/spreadsheetml/2006/main')
        $calculation = $xml.SelectSingleNode('/m:workbook/m:calcPr', $namespaces)
        $calculation.SetAttribute('calcMode', 'autoNoTable')
        $calculation.SetAttribute('iterate', '1')
        $calculation.SetAttribute('iterateCount', '100')
        $calculation.SetAttribute('iterateDelta', '0.001')
        $entry.Delete()
        $entry = $archive.CreateEntry('xl/workbook.xml')
        $writer = [IO.StreamWriter]::new($entry.Open(), [Text.UTF8Encoding]::new($false))
        try { $writer.Write($xml.OuterXml) } finally { $writer.Dispose() }
    } finally { $archive.Dispose() }
}

$excel = $null
$book = $null
$saved = $false
$oldAutoFill = $null
try {
    $excel = New-Object -ComObject Excel.Application
    $excel.Visible = $false
    $excel.DisplayAlerts = $false
    $oldAutoFill = $excel.AutoCorrect.AutoFillFormulasInLists
    $excel.AutoCorrect.AutoFillFormulasInLists = $false
    $book = $excel.Workbooks.Open($WorkingCopy, 0, $false)
    $excel.Calculation = -4135 # Recalculate once after the batch, not after each table change.
    $firstSheet = $book.ActiveSheet.Name
    $source = Get-Content -LiteralPath $SourceJson -Raw -Encoding UTF8 | ConvertFrom-Json
    $roles = [ordered]@{ Rules='PA_Rules'; Matches='PA_Matches'; Register='PA_Register'; Imports='PA_Imports'; Spending='PA_Spending' }
    $sheetNames = [ordered]@{}
    $reviewSheets = @{}
    foreach ($role in $roles.Keys) {
        $sheet = Find-ReviewSheet $book $role $roles[$role]
        $sheetNames[$role] = $sheet.Name
        $reviewSheets[$role] = $sheet
    }
    $tables = @{}
    foreach ($role in $roles.Keys) { $tables[$role] = @(Read-TableRows $reviewSheets[$role] $roles[$role] $source.schema.$role) }
    $review = @{ sheetNames = $sheetNames; tables = $tables; rules = $tables.Rules; transactions = $tables.Register }
    [IO.File]::WriteAllText($ReviewJson, ($review | ConvertTo-Json -Depth 32 -Compress), [Text.UTF8Encoding]::new($false))
    & $NodePath $ModelScript $SourceJson $ReviewJson $ModelJson
    if ($LASTEXITCODE -ne 0) { throw 'Could not build workbook review data.' }
    $model = Get-Content -LiteralPath $ModelJson -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($definition in $model.sheets) { Write-ReviewSheet $book $definition }
    $spending = $book.Worksheets.Item($sheetNames.Spending)
    if ($spending.Index -ne 1) { $spending.Move($book.Worksheets.Item(1)) }
    $openingSheet = if ($tables.Spending.Count -eq 0) { $sheetNames.Spending } else { $firstSheet }
    $book.Worksheets.Item($openingSheet).Activate()
    $excel.Calculation = 2
    $excel.Iteration = $true
    $excel.MaxIterations = 100
    $excel.MaxChange = 0.001
    $excel.CalculateFullRebuild()
    $book.Save()
    $saved = $true
    [Console]::WriteLine(($model.summary | ConvertTo-Json -Compress))
} finally {
    if ($book) { $book.Close($false); [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($book) }
    if ($excel) { if ($null -ne $oldAutoFill) { $excel.AutoCorrect.AutoFillFormulasInLists = $oldAutoFill }; $excel.Quit(); [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($excel) }
    if ($saved) { Set-WorkbookCalculationDefaults $WorkingCopy }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
